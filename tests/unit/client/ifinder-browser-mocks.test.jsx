// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The two mocks of the iFinder browser's server routes (slice S6a):
 *
 * 1. The Playwright helper `tests/e2e/helpers/ifinderBrowserRoutes.js`, driven
 *    with a fake `page` and fake `route` objects: which requests it answers,
 *    which it leaves to the next handler or the server (`route.fallback()`),
 *    injected errors (also `{ once: true }`), and the batch it derives from
 *    the sent ids.
 * 2. Both mocks answer the same request the same way (one table of requests).
 * 3. The jest module mock `helpers/ifinderBrowserApiMock.js` behaves like the
 *    server where the fixtures allow it, and rejects like the real functions.
 *
 * The Playwright helper finds the fixtures through `import.meta`, which jest's
 * CommonJS transform cannot run; that one module is replaced here.
 */

jest.mock('../../e2e/helpers/ifinderBrowserFixtureDir.js', () => ({
  IFINDER_BROWSER_FIXTURE_DIR: require('path').dirname(
    require.resolve('../../fixtures/ifinder-browser/profiles.json')
  )
}));

import fs from 'fs';
import path from 'path';
import { AxiosError } from 'axios';
import { RETRY_AFTER_SECONDS, mockIFinderBrowser } from '../../e2e/helpers/ifinderBrowserRoutes.js';
import {
  NO_HITS_QUERY,
  UNSELECTABLE_HIT,
  UNSELECTABLE_QUERY,
  createIFinderBrowserApiMock
} from './helpers/ifinderBrowserApiMock.js';
import { hitSchema } from './helpers/ifinderBrowserSchemas.js';
import {
  browserErrorOf,
  errorCodeOf,
  normalizeFacetValuesPage,
  normalizeProfileConfig,
  normalizeProfileListing,
  normalizeSearchPage
} from '../../../client/src/features/ifinder-browser/contract.js';

const FIXTURE_DIR = path.resolve(__dirname, '../../fixtures/ifinder-browser');
const readFixture = name =>
  JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8'));

const ORIGIN = 'http://localhost:3000';
const IFINDER = `${ORIGIN}/api/integrations/ifinder`;

/** A Playwright glob as a regular expression: `**` any characters, `*` any but `/`. */
const globToRegExp = glob =>
  new RegExp(
    `^${glob
      .split('**')
      .map(part =>
        part
          .split('*')
          .map(text => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('[^/]*')
      )
      .join('.*')}$`
  );

/** A page whose `route` records the handlers, and `send` that runs a request through them. */
function fakePage() {
  const handlers = [];
  return {
    async route(glob, handler) {
      handlers.push({ pattern: globToRegExp(glob), handler });
    },
    /**
     * Run one request through the handlers, the newest first, as Playwright does.
     *
     * @returns {Promise<{handled: boolean, status?: number, json?: Object, headers?: Object,
     *   contentType?: string}>} `handled: false` when every handler fell back (the server answers).
     */
    async send(url, { method = 'GET', body } = {}) {
      for (const { pattern, handler } of [...handlers].reverse()) {
        if (!pattern.test(url)) continue;
        let outcome = null;
        const route = {
          request: () => ({
            url: () => url,
            method: () => method,
            postDataJSON: () => {
              if (body instanceof Error) throw body;
              return body === undefined ? null : JSON.parse(JSON.stringify(body));
            }
          }),
          fulfill: async options => {
            outcome = {
              handled: true,
              status: options.status ?? 200,
              json: options.json ?? JSON.parse(options.body),
              headers: options.headers ?? {},
              contentType: options.contentType
            };
          },
          fallback: async () => {
            outcome = { handled: false };
          }
        };
        await handler(route);
        if (outcome?.handled) return outcome;
      }
      return { handled: false };
    }
  };
}

/** Set up the Playwright helper on a fake page (without the `_config` patch, which fetches). */
async function playwright(options = {}) {
  const page = fakePage();
  const ifinder = await mockIFinderBrowser(page, { patchConfig: false, ...options });
  return { page, ifinder };
}

describe('the Playwright helper (tests/e2e/helpers/ifinderBrowserRoutes.js)', () => {
  test.each([
    ['GET', '/files/sharepoint-einkauf%3A5be038bf'],
    ['GET', '/files/sharepoint-einkauf%3A5be038bf/content'],
    ['GET', '/authorization'],
    ['GET', '/profiles/contracts/facets'],
    ['POST', '/profiles'],
    ['GET', '/documents/_search'],
    ['GET', '/facets/application.keyword/_search']
  ])(
    'Given %s %s, which is no browser route, then it goes to the next handler or the server (fallback, not 404)',
    async (method, rest) => {
      const { page, ifinder } = await playwright();

      const outcome = await page.send(`${IFINDER}${rest}`, { method, body: {} });

      expect(outcome).toEqual({ handled: false });
      expect(Object.values(ifinder.requests).flat()).toEqual([]);
    }
  );

  test('Given E1–E4 at the root and under a subpath, then each is answered from the fixtures and recorded', async () => {
    const { page, ifinder } = await playwright();

    for (const base of [IFINDER, `${ORIGIN}/ihub/api/integrations/ifinder`]) {
      expect((await page.send(`${base}/profiles`)).json).toEqual(readFixture('profiles'));
      const config = await page.send(`${base}/profiles/contracts`);
      expect(config.json).toEqual(readFixture('profile-config'));
      expect(config.headers['Cache-Control']).toBe('private, max-age=300');
      const search = await page.send(`${base}/documents/_search`, {
        method: 'POST',
        body: { q: 'rahmenvertrag', projectId: 'p1' }
      });
      expect(search.json).toEqual(readFixture('search-page1'));
      const values = await page.send(`${base}/facets/navigationTree/_search`, {
        method: 'POST',
        body: { profileId: 'contracts', node: ['SharePoint', 'Einkauf'] }
      });
      expect(values.json).toEqual(readFixture('tree-child'));
    }
    expect(ifinder.requests.search.map(request => request.body)).toEqual([
      { q: 'rahmenvertrag', projectId: 'p1' },
      { q: 'rahmenvertrag', projectId: 'p1' }
    ]);
  });

  test('Given a load-more flow, when it follows nextCursor, then page 2 answers nextCursor: null and the flow ends without INVALID_CURSOR', async () => {
    const { page } = await playwright();
    const search = body => page.send(`${IFINDER}/documents/_search`, { method: 'POST', body });

    const first = await search({ q: 'x' });
    const second = await search({ q: 'x', cursor: first.json.nextCursor, facets: false });

    expect(first.json.nextCursor).toBe(readFixture('search-page1').nextCursor);
    expect(second.status).toBe(200);
    expect(second.json).toEqual({
      ...readFixture('search-page2'),
      nextCursor: null,
      profileId: 'contracts'
    });
  });

  test('Given a node on a terms facet, then E4 answers the node problem: /node, FACET_NOT_TREE', async () => {
    const { page } = await playwright();

    const outcome = await page.send(`${IFINDER}/facets/application.keyword/_search`, {
      method: 'POST',
      body: { profileId: 'contracts', node: ['PDF'] }
    });

    expect(outcome.status).toBe(400);
    expect(outcome.json).toEqual(readFixture('errors/validation-node-not-tree'));
  });

  test('Given an injected error as a string, then the route answers with it every time', async () => {
    const { page } = await playwright({ errors: { search: 'timeout' } });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const outcome = await page.send(`${IFINDER}/documents/_search`, {
        method: 'POST',
        body: { q: 'x' }
      });
      expect(outcome).toMatchObject({
        status: 504,
        contentType: 'application/problem+json',
        json: { code: 'TIMEOUT' }
      });
    }
  });

  test('Given an injected error with once: true, then only the first request gets it', async () => {
    const { page } = await playwright({
      errors: { search: { problem: 'rate-limited', once: true } }
    });

    const first = await page.send(`${IFINDER}/documents/_search`, {
      method: 'POST',
      body: { q: 'x' }
    });
    const second = await page.send(`${IFINDER}/documents/_search`, {
      method: 'POST',
      body: { q: 'x' }
    });

    expect(first).toMatchObject({ status: 429, json: { code: 'RATE_LIMITED' } });
    expect(first.headers['Retry-After']).toBe(String(RETRY_AFTER_SECONDS));
    expect(second.status).toBe(200);
  });

  test('Given a batch of new, member and skipped ids, then added are the new ones, items are the new one then the member, 201 with Location', async () => {
    const { page, ifinder } = await playwright();
    const fixture = readFixture('batch-partial');
    const newId = readFixture('search-page2').items[0].documentId;
    const ids = [newId, fixture.alreadyMember[0], fixture.skipped[0].documentId];

    const outcome = await page.send(`${ORIGIN}/api/projects/p1/items`, {
      method: 'POST',
      body: {
        items: ids.map(documentId => ({
          kind: 'ifinder-document',
          ref: { documentId, searchProfile: 'contracts' }
        }))
      }
    });

    expect(outcome.status).toBe(201);
    expect(outcome.headers.Location).toBe('/api/projects/p1/items');
    expect(outcome.json.added).toEqual([newId]);
    expect(outcome.json.alreadyMember).toEqual(fixture.alreadyMember);
    expect(outcome.json.skipped).toEqual([fixture.skipped[0]]);
    // As ProjectService.addItems: the stored items of added, then of alreadyMember.
    expect(outcome.json.items.map(item => item.ref.documentId)).toEqual([
      newId,
      fixture.alreadyMember[0]
    ]);
    expect(outcome.json.items[1]).toEqual(
      fixture.items.find(item => item.ref.documentId === fixture.alreadyMember[0])
    );
    expect(outcome.json.items[0]).toMatchObject({
      ref: { documentId: newId, searchProfile: 'contracts' },
      name: readFixture('search-page2').items[0].title,
      cache: { ttlSeconds: 7200 }
    });
    expect(outcome.json.items[0].id).toMatch(/^itm_[A-Za-z0-9_-]+$/);
    expect(ifinder.requests.addItems).toHaveLength(1);
  });

  test('Given the five ids of the fixture, then the answer is batch-partial.json', async () => {
    const { page } = await playwright();
    const fixture = readFixture('batch-partial');
    const ids = [
      ...fixture.added,
      ...fixture.alreadyMember,
      ...fixture.skipped.map(entry => entry.documentId)
    ];

    const outcome = await page.send(`${ORIGIN}/api/admin/projects/p1/items`, {
      method: 'POST',
      body: { items: ids.map(documentId => ({ kind: 'ifinder-document', ref: { documentId } })) }
    });

    expect(outcome.json).toEqual(fixture);
  });

  test('Given a batch of members only, then nothing is added: 200 without Location', async () => {
    const { page } = await playwright();
    const [member] = readFixture('batch-partial').alreadyMember;

    const outcome = await page.send(`${ORIGIN}/api/projects/p1/items`, {
      method: 'POST',
      body: { items: [{ kind: 'ifinder-document', ref: { documentId: member } }] }
    });

    expect(outcome.status).toBe(200);
    expect(outcome.headers).toEqual({});
    expect(outcome.json).toEqual({
      items: [readFixture('batch-partial').items.find(item => item.ref.documentId === member)],
      added: [],
      alreadyMember: [member],
      skipped: []
    });
  });

  test.each([
    ['the quota skip alone', ['quota']],
    ['the quota skip and a member', ['quota', 'member']]
  ])(
    'Given a batch of %s, then nothing is added and the project is full: 413 QUOTA_FILES with limit and used, as backend.md E5 says',
    async (_, which) => {
      const { page } = await playwright();
      const fixture = readFixture('batch-partial');
      const idOf = { quota: fixture.skipped[0].documentId, member: fixture.alreadyMember[0] };
      const ids = which.map(name => idOf[name]);

      const outcome = await page.send(`${ORIGIN}/api/projects/p1/items`, {
        method: 'POST',
        body: { items: ids.map(documentId => ({ kind: 'ifinder-document', ref: { documentId } })) }
      });

      expect(outcome.status).toBe(413);
      expect(outcome.json).toEqual(readFixture('errors/quota-files'));
    }
  );

  test('Given a batch with the quota skip and one new document, then the new one is added: 201, the skip reported, no 413', async () => {
    const { page } = await playwright();
    const batch = readFixture('batch-partial');
    const newId = readFixture('search-page1').items[5].documentId;
    const ids = [batch.skipped[0].documentId, newId];

    const outcome = await page.send(`${ORIGIN}/api/projects/p1/items`, {
      method: 'POST',
      body: { items: ids.map(documentId => ({ kind: 'ifinder-document', ref: { documentId } })) }
    });

    expect(outcome.status).toBe(201);
    expect(outcome.json.added).toEqual([newId]);
    expect(outcome.json.skipped).toEqual([batch.skipped[0]]);
  });

  test('Given a single item, an upload or a GET on …/items, then the real route answers', async () => {
    const { page, ifinder } = await playwright();
    const url = `${ORIGIN}/api/projects/p1/items`;

    expect(await page.send(url, { method: 'POST', body: { kind: 'url', ref: {} } })).toEqual({
      handled: false
    });
    expect(
      await page.send(url, { method: 'POST', body: new SyntaxError('multipart body') })
    ).toEqual({ handled: false });
    expect(await page.send(url)).toEqual({ handled: false });
    expect(ifinder.requests.addItems).toEqual([]);
  });
});

// ─────────────────────────── both mocks answer alike ───────────────────────────

const page1 = readFixture('search-page1');
const batch = readFixture('batch-partial');

/**
 * One request per row: the jest mock function and its arguments, the Playwright
 * request, and the normaliser the real function applies.
 */
const SAME_ANSWER_TABLE = [
  ['E1', 'fetchIFinderProfiles', [], 'GET', '/profiles', null, normalizeProfileListing],
  ...['contracts', 'offers', 'intranet', 'hr'].map(profileId => [
    `E2 ${profileId}`,
    'fetchIFinderProfileConfig',
    [{ profileId }],
    'GET',
    `/profiles/${profileId}`,
    null,
    normalizeProfileConfig
  ]),
  ...[
    { q: 'rahmenvertrag' },
    { q: '', projectId: 'p1' },
    { q: NO_HITS_QUERY },
    { q: 'x', cursor: page1.nextCursor, facets: false, projectId: 'p1' },
    { q: 'x', cursor: 'stale' },
    { q: 'x', profileId: 'hr' },
    { q: 'x', profileId: 'offers', facets: false },
    { q: 'x', filters: [{ facet: 'application.keyword', values: ['PDF', 'Word'] }] },
    { q: 'x', filters: [{ facet: 'modificationDate', values: ['2025'] }] },
    { q: 'x', filters: [{ facet: 'application.keyword', range: { from: '2025-01-01' } }] },
    { q: 'x', sort: '-modificationDate' },
    { q: 'x', sort: 'title' },
    { q: 'x', limit: 5, facets: false },
    { q: 'x', filters: [{ facet: 'languages.keyword', values: ['de'] }] },
    { q: UNSELECTABLE_QUERY, projectId: 'p1' },
    { q: '', documentIds: [page1.items[3].documentId, 'gone'], facets: false },
    { q: 'x', documentIds: [page1.items[3].documentId] },
    { q: '', documentIds: [page1.items[3].documentId], sort: 'relevance', profileId: 'hr' }
  ].map(body => [
    `E3 ${JSON.stringify(body)}`,
    'searchIFinderDocuments',
    [body],
    'POST',
    '/documents/_search',
    body,
    normalizeSearchPage
  ]),
  ...[
    ['application.keyword', { profileId: 'contracts' }],
    ['sourceName.keyword', { profileId: 'contracts', prefix: 'share' }],
    ['creators.keyword', { profileId: 'offers' }],
    ['navigationTree', { profileId: 'contracts', node: [] }],
    ['navigationTree', { profileId: 'contracts', node: ['SharePoint', 'Einkauf'] }],
    ['modificationDate', { profileId: 'contracts' }],
    ['department.keyword', { profileId: 'contracts' }],
    ['application.keyword', { profileId: 'contracts', node: ['PDF'] }],
    ['application.keyword', { profileId: 'hr' }]
  ].map(([facetId, body]) => [
    `E4 ${facetId} ${JSON.stringify(body)}`,
    'searchIFinderFacetValues',
    [{ facetId, ...body }],
    'POST',
    `/facets/${facetId}/_search`,
    body,
    normalizeFacetValuesPage
  ]),
  ...[
    [...batch.added, ...batch.alreadyMember, ...batch.skipped.map(entry => entry.documentId)],
    [page1.items[5].documentId, batch.alreadyMember[0]],
    [batch.alreadyMember[0]],
    [batch.skipped[0].documentId, batch.alreadyMember[0]]
  ].flatMap(ids => {
    const items = ids.map(documentId => ({ kind: 'ifinder-document', ref: { documentId } }));
    return [
      [
        `E5 ${ids.length} ids`,
        'addProjectItems',
        ['p1', items],
        'POST',
        `${ORIGIN}/api/projects/p1/items`,
        { items },
        value => value
      ],
      [
        `E6 ${ids.length} ids`,
        'addAdminProjectItems',
        ['p1', items],
        'POST',
        `${ORIGIN}/api/admin/projects/p1/items`,
        { items },
        value => value
      ]
    ];
  })
];

describe('the jest mock and the Playwright helper answer the same request the same way', () => {
  const api = createIFinderBrowserApiMock();

  test.each(SAME_ANSWER_TABLE)('%s', async (_, name, args, method, route, body, normalize) => {
    const { page } = await playwright();
    const url = route.startsWith('http') ? route : `${IFINDER}${route}`;

    const fromJest = await api[name](...args).then(
      value => ({ value }),
      error => ({ problem: { code: errorCodeOf(error), status: browserErrorOf(error).status } })
    );
    const outcome = await page.send(url, { method, body: body ?? undefined });
    const fromPlaywright =
      outcome.status >= 400
        ? { problem: { code: outcome.json.code, status: outcome.status } }
        : { value: normalize(outcome.json) };

    expect(outcome.handled).toBe(true);
    expect(fromJest).toEqual(fromPlaywright);
  });
});

// ─────────────────────────── the jest mock, closer to the server ───────────────────────────

describe('the jest mock (helpers/ifinderBrowserApiMock.js) answers as the server would', () => {
  const api = createIFinderBrowserApiMock();

  beforeEach(() => api.__control.reset());

  test('Given a profile, then E3 echoes it; a profile the listing does not name is refused as E2 refuses it', async () => {
    const offers = await api.searchIFinderDocuments({ q: 'x', profileId: 'offers' });
    const fallback = await api.searchIFinderDocuments({ q: 'x' });
    const refused = await api
      .searchIFinderDocuments({ q: 'x', profileId: 'hr' })
      .catch(caught => caught);

    expect(offers.profileId).toBe('offers');
    expect(fallback.profileId).toBe(readFixture('profiles').defaultProfile);
    expect(errorCodeOf(refused)).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(browserErrorOf(refused).status).toBe(403);
  });

  test("Given filters, then the values they name are selected in page 1's facet blocks, and only those", async () => {
    const page = await api.searchIFinderDocuments({
      q: 'x',
      filters: [
        { facet: 'application.keyword', values: ['PDF', 'Word'] },
        { facet: 'creators.keyword', values: ['Doe, Jane'], exclude: true }
      ]
    });
    const selected = page.facets.flatMap(block =>
      block.values.filter(value => value.selected).map(value => `${block.id}=${value.value}`)
    );

    expect(selected).toEqual([
      'application.keyword=PDF',
      'application.keyword=Word',
      'creators.keyword=Doe, Jane'
    ]);
  });

  test('Given facets: false on page 1, then facets is null', async () => {
    expect((await api.searchIFinderDocuments({ q: 'x', facets: false })).facets).toBeNull();
    expect((await api.searchIFinderDocuments({ q: 'x' })).facets).not.toBeNull();
  });

  test('Given a limit, then page 1 is sliced to it, capped at 50', async () => {
    expect((await api.searchIFinderDocuments({ q: 'x', limit: 5 })).items).toHaveLength(5);
    expect((await api.searchIFinderDocuments({ q: 'x', limit: 80 })).items).toHaveLength(20);
  });

  test('Given a restore with a limit, an empty q, facets and no filters, then the mock ignores limit and facets as backend.md E3 says: every known id comes back, in the order asked', async () => {
    const ids = [page1.items[4].documentId, 'gone', page1.items[2].documentId];

    const page = await api.searchIFinderDocuments({
      documentIds: ids,
      limit: 1,
      q: '  ',
      filters: [],
      facets: true
    });

    expect(page.items.map(hit => hit.documentId)).toEqual([ids[0], ids[2]]);
    expect(page).toMatchObject({ nextCursor: null, total: 2, truncated: false, facets: null });
  });

  test.each([
    ['a q with text', { q: NO_HITS_QUERY }],
    ['filters', { filters: [{ facet: 'application.keyword', values: ['PDF'] }] }],
    ['a sort', { sort: 'relevance' }]
  ])(
    'Given a restore with %s, then the mock refuses it as the server does: 400 NOT_WITH_DOCUMENT_IDS, before the profile is checked',
    async (_, extra) => {
      const error = await api
        .searchIFinderDocuments({
          documentIds: [page1.items[4].documentId],
          profileId: 'hr',
          ...extra
        })
        .catch(caught => caught);

      expect(browserErrorOf(error)).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
      expect(browserErrorOf(error).errors).toEqual(
        readFixture('errors/validation-not-with-document-ids').errors
      );
      expect(browserErrorOf(error).errors[0].code).toBe('NOT_WITH_DOCUMENT_IDS');
    }
  );

  test('Given a restore the real function refuses (no id, or with a cursor), then the mock rejects the same way', async () => {
    const empty = await api.searchIFinderDocuments({ documentIds: [] }).catch(caught => caught);
    const withCursor = await api
      .searchIFinderDocuments({ documentIds: ['d1'], cursor: page1.nextCursor })
      .catch(caught => caught);

    expect(empty).toBeInstanceOf(RangeError);
    expect(withCursor).toBeInstanceOf(TypeError);
  });

  test('Given no projectId, then no hit carries inProject; with one, hit 1 does', async () => {
    const without = await api.searchIFinderDocuments({ q: 'x' });
    const withProject = await api.searchIFinderDocuments({ q: 'x', projectId: 'p1' });

    expect(without.items.filter(hit => hit.inProject)).toEqual([]);
    expect(withProject.items[0].inProject).toEqual(page1.items[0].inProject);
  });

  test('Given a facet the profile does not list, then E4 answers 404 NOT_FOUND; a node on a terms facet 400', async () => {
    const unknown = await api
      .searchIFinderFacetValues({ facetId: 'department.keyword', profileId: 'contracts' })
      .catch(caught => caught);
    const nodeOnTerms = await api
      .searchIFinderFacetValues({
        facetId: 'application.keyword',
        profileId: 'contracts',
        node: ['PDF']
      })
      .catch(caught => caught);

    expect(browserErrorOf(unknown)).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(browserErrorOf(nodeOnTerms)).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
  });

  test('Given a node on a terms facet, then the 400 points at /node with FACET_NOT_TREE, not at a filter', async () => {
    const error = await api
      .searchIFinderFacetValues({
        facetId: 'application.keyword',
        profileId: 'contracts',
        node: ['PDF']
      })
      .catch(caught => caught);

    expect(browserErrorOf(error).errors).toEqual([
      { pointer: '/node', code: 'FACET_NOT_TREE', message: expect.any(String) }
    ]);
  });

  test.each([
    ['values on a date facet', { facet: 'modificationDate', values: ['2025'] }],
    ['values on the folder facet', { facet: 'navigationTree', values: ['SharePoint'] }],
    ['a range on a terms facet', { facet: 'application.keyword', range: { from: '2025-01-01' } }]
  ])(
    'Given %s, when E3 is searched, then the 400 names FACET_KIND_MISMATCH at the filter, as the fixture says',
    async (_label, filter) => {
      const error = await api
        .searchIFinderDocuments({ q: 'x', filters: [filter] })
        .catch(caught => caught);

      expect(browserErrorOf(error)).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
      expect(browserErrorOf(error).errors).toEqual(
        readFixture('errors/validation-facet-kind-mismatch').errors
      );
      expect(browserErrorOf(error).errors[0]).toMatchObject({ code: 'FACET_KIND_MISMATCH' });
    }
  );

  test('Given values on a terms facet and a range on the date facet, when E3 is searched, then no FACET_KIND_MISMATCH: page 1 is answered', async () => {
    const page = await api.searchIFinderDocuments({
      q: 'x',
      filters: [
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'modificationDate', range: { from: '2025-01-01' } }
      ]
    });

    expect(page.items).toHaveLength(20);
  });

  test('Given a sort the profile config does not offer, when E3 is searched, then the 400 names INVALID_SORT at /sort; every offered sort is answered', async () => {
    const error = await api
      .searchIFinderDocuments({ q: 'x', sort: 'title' })
      .catch(caught => caught);

    expect(browserErrorOf(error)).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
    expect(browserErrorOf(error).errors).toEqual([
      { pointer: '/sort', code: 'INVALID_SORT', message: expect.any(String) }
    ]);
    for (const { id } of readFixture('profile-config').sortOptions) {
      expect((await api.searchIFinderDocuments({ q: 'x', sort: id })).items).toHaveLength(20);
    }
  });

  test('Given a restore with a sort and filters the search would refuse for their kind, when E3 is searched, then the 400 is the restore one (NOT_WITH_DOCUMENT_IDS), not INVALID_SORT or FACET_KIND_MISMATCH', async () => {
    const error = await api
      .searchIFinderDocuments({
        documentIds: [page1.items[0].documentId],
        sort: 'title',
        filters: [{ facet: 'modificationDate', values: ['2025'] }]
      })
      .catch(caught => caught);

    expect(browserErrorOf(error).errors.map(item => item.code)).toEqual(['NOT_WITH_DOCUMENT_IDS']);
  });

  test('Given a filter on a facet the profile config does not list, when E3 is searched, then 400 VALIDATION_FAILED with UNKNOWN_FACET, as the server answers it', async () => {
    const error = await api
      .searchIFinderDocuments({
        q: 'x',
        profileId: 'contracts',
        filters: [{ facet: 'languages.keyword', values: ['de'] }]
      })
      .catch(caught => caught);

    expect(browserErrorOf(error)).toMatchObject({ code: 'VALIDATION_FAILED', status: 400 });
    expect(browserErrorOf(error).errors).toEqual(readFixture('errors/validation-failed').errors);
    expect(browserErrorOf(error).errors[0].code).toBe('UNKNOWN_FACET');
    // The fallback config of `offers` has the facet: the same filter is answered there.
    const offers = await api.searchIFinderDocuments({
      q: 'x',
      profileId: 'offers',
      filters: [{ facet: 'languages.keyword', values: ['de'] }]
    });
    expect(offers.items).toHaveLength(20);
  });

  test('Given the query UNSELECTABLE_QUERY, when E3 is searched, then page 1 starts with a hit that carries selectable: false and keeps its 20 hits; the other hits stay selectable', async () => {
    const page = await api.searchIFinderDocuments({ q: UNSELECTABLE_QUERY });

    expect(hitSchema.safeParse(UNSELECTABLE_HIT).success).toBe(true);
    expect(page.items).toHaveLength(20);
    expect(page.total).toBe(page1.total);
    expect(page.items[0]).toMatchObject({
      documentId: UNSELECTABLE_HIT.documentId,
      selectable: false
    });
    expect(page.items.slice(1).every(hit => hit.selectable === true)).toBe(true);
    expect(page.items.slice(1).map(hit => hit.documentId)).toEqual(
      page1.items.slice(0, -1).map(hit => hit.documentId)
    );
  });

  test('Given a load-more flow from page 1, when it follows nextCursor, then page 2 is the last page (nextCursor null) and no request fails', async () => {
    const pages = [await api.searchIFinderDocuments({ q: 'x' })];
    while (pages.at(-1).nextCursor) {
      expect(pages.length).toBeLessThan(5);
      pages.push(
        await api.searchIFinderDocuments({ q: 'x', cursor: pages.at(-1).nextCursor, facets: false })
      );
    }

    expect(pages).toHaveLength(2);
    expect(pages.flatMap(page => page.items)).toHaveLength(40);
    expect(pages[1].items).toEqual(normalizeSearchPage(readFixture('search-page2')).items);
  });

  test('Given each terms facet, then E4 answers its own values; a prefix narrows them', async () => {
    const sources = await api.searchIFinderFacetValues({
      facetId: 'sourceName.keyword',
      profileId: 'contracts'
    });
    const narrowed = await api.searchIFinderFacetValues({
      facetId: 'sourceName.keyword',
      profileId: 'contracts',
      prefix: 'SHARE'
    });

    expect(sources.items.map(item => item.value)).toEqual(
      page1.facets.find(block => block.id === 'sourceName.keyword').values.map(v => v.value)
    );
    expect(narrowed.items.map(item => item.value)).toEqual([
      'SharePoint Einkauf',
      'SharePoint Vertrieb'
    ]);
  });

  test('Given a 429 problem without an explicit Retry-After, then it carries 30 seconds, as the Playwright helper sends', async () => {
    api.__control.rejectNext('searchIFinderDocuments', 'rate-limited');

    const error = await api.searchIFinderDocuments({ q: 'x' }).catch(caught => caught);

    expect(browserErrorOf(error).retryAfter).toBe(RETRY_AFTER_SECONDS);
  });

  test('Given resolveNext and deferNext with a wire page, then the search resolves with it normalised, as the real function does', async () => {
    const wire = {
      ...readFixture('search-page2'),
      items: [{ ...page1.items[1], deepLink: 'javascript:alert(1)', score: 3 }]
    };
    api.__control.resolveNext('searchIFinderDocuments', wire);
    const deferred = api.__control.deferNext('searchIFinderDocuments');

    const resolved = await api.searchIFinderDocuments({ q: 'x' });
    const pending = api.searchIFinderDocuments({ q: 'x' });
    deferred.resolve(wire);
    const late = await pending;

    expect(resolved).toEqual(normalizeSearchPage(wire));
    expect(resolved.items[0].deepLink).toBeNull();
    expect(resolved.items[0]).not.toHaveProperty('score');
    expect(late).toEqual(resolved);
  });

  test('Given addAdminProjectItems fails, then it rejects with the raw axios error, as makeAdminApiCall does; addProjectItems with the enhanced one', async () => {
    api.__control.rejectNext('addAdminProjectItems', 'quota-files');
    api.__control.rejectNext('addProjectItems', 'quota-files');
    const items = [{ kind: 'ifinder-document', ref: { documentId: 'd1' } }];

    const admin = await api.addAdminProjectItems('p1', items).catch(caught => caught);
    const user = await api.addProjectItems('p1', items).catch(caught => caught);

    expect(admin).toBeInstanceOf(AxiosError);
    expect(admin.originalError).toBeUndefined();
    expect(admin.response.status).toBe(413);
    expect(user).not.toBeInstanceOf(AxiosError);
    expect(user.originalError).toBeInstanceOf(AxiosError);
    expect(browserErrorOf(admin)).toEqual(browserErrorOf(user));
  });

  test('Given an id the real function refuses, then the mock rejects with the same TypeError', async () => {
    for (const call of [
      () => api.fetchIFinderProfileConfig({ profileId: '..' }),
      () => api.searchIFinderFacetValues({ facetId: '', profileId: 'contracts' }),
      () => api.addProjectItems(undefined, []),
      () => api.addAdminProjectItems('.', [])
    ]) {
      await expect(call()).rejects.toBeInstanceOf(TypeError);
    }
  });

  test('Given __fixtures, then every read is a fresh deep copy', () => {
    const first = api.__fixtures;
    first.searchPage1.items[0].title = 'changed';
    first.profiles.items.length = 0;

    expect(api.__fixtures.searchPage1.items[0].title).toBe(page1.items[0].title);
    expect(api.__fixtures.profiles.items).toHaveLength(3);
  });
});
