// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A saved iFinder search with the browser's filters and sort (plan 5.2 S7,
 * backend.md slice 7; security C37–C39, K8).
 *
 * The read of a saved search and the browser's search (E3) run against the
 * same golden iFinder stand-in (`golden/surfaces/ifinderStandIn.js`), which
 * records what iHub sends it. The request golden is that both send the same
 * compiled `filters[]` and the same `sort` for the same state.
 *
 * - C37: stored filters are compiled on every read; a stored filter that no
 *   longer fits the profile is refused (`INVALID_REF`) and nothing is searched.
 * - C38: the reader's grant and profile are checked on every read, cached or
 *   not; a profile the reader may not use is never sent.
 * - C39 / K8: the cache key holds filters, sort, the effective length and the
 *   reader's id (not the e-mail).
 */
import crypto from 'node:crypto';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const BOB = { id: 'user-bob', name: 'Bob', email: 'bob@example.com', groups: ['noifinder'] };
const h = await createHarness({ users: [ADA, BOB] });

const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, CONTRACT_QUERY } = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { getItemText } = await import('../services/knowledge/ItemTextService.js');
const { createSourceManager } = await import('../sources/index.js');
const { default: IFinderHandler } = await import('../sources/IFinderHandler.js');
const { ifinderQueryKind, savedSearchName } =
  await import('../services/projects/kinds/linkKinds.js');

const corpus = contractCorpus();
const standIn = await startIFinderStandIn({
  resultSet: corpus,
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const users = { ada: ADA, bob: BOB };
const app = await startBrowserApp({ router, errorHandler, users });
const AS_ADA = { 'x-test-user': 'ada' };

/** Two filters and a sort the browser offers for `contracts` (E2 of the contract fixtures). */
const TWO_FILTERS = Object.freeze([
  { facet: 'application.keyword', values: ['PDF', 'Word'] },
  { facet: 'modificationDate', range: { from: '2025-01-01' } }
]);
const PROJECT = Object.freeze({ id: 'prj_savedsearch000000001', name: 'Saved searches' });

/** A saved search item as the store holds it. */
function savedSearch(id, ref) {
  return { id, kind: 'ifinder-query', storage: 'link', status: 'ready', name: 'Search', ref };
}

/** The searches the stand-in answered (configuration reads and document reads left out). */
const searches = () => standIn.requests.filter(request => request.path.endsWith('/_search'));

/** What a search sent that decides its hits: the profile in the path, the filters, the sort. */
function searchShape(request) {
  return {
    profile: request.path.match(/search-profiles\/([^/]+)\/_search/)?.[1],
    filters: (request.body?.filters ?? []).map(filter => filter.query),
    sort: request.query.sort
  };
}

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

/** Read an item as `user`, as a chat of the project does. */
const read = (item, user = ADA) =>
  getItemText(PROJECT, item, { user, chatId: 'chat-saved-search' });

let handler;

afterAll(async () => {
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
  handler = createSourceManager().getHandler('ifinder');
  handler.cache.clear();
});

describe('Reading a saved search with filters (C37, request golden)', () => {
  test('Given a saved search with two filters, when read, then iFinder gets the same compiled filters and sort as E3 for that state', async () => {
    const e3 = await post(
      app.url,
      '/documents/_search',
      {
        profileId: 'contracts',
        q: CONTRACT_QUERY,
        filters: TWO_FILTERS,
        sort: '-modificationDate',
        facets: false
      },
      AS_ADA
    );
    expect(e3.status).toBe(200);
    const [browserSearch] = searches();
    standIn.reset();
    standIn.useResultSet(corpus);

    const result = await read(
      savedSearch('itm_golden', {
        query: CONTRACT_QUERY,
        searchProfile: 'contracts',
        maxResults: 3,
        filters: TWO_FILTERS,
        sort: '-modificationDate'
      })
    );

    const [itemSearch] = searches();
    expect(searchShape(itemSearch)).toEqual(searchShape(browserSearch));
    expect(searchShape(itemSearch)).toEqual({
      profile: 'contracts',
      filters: [
        '(application.keyword:"PDF" OR application.keyword:"Word")',
        '(modificationDate:[2025-01-01 TO *])'
      ],
      sort: 'modificationDate:desc'
    });
    // The hits the read used are E3's first hits, in E3's order.
    const firstIds = e3.body.items.slice(0, 3).map(item => item.documentId);
    const readIds = [...result.text.matchAll(/<document id="([^"]+)"/g)].map(match => match[1]);
    expect(readIds).toEqual(firstIds);
  });

  test('Given an old saved search without filters or sort, when read, then the request is the one it always was', async () => {
    const result = await read(
      savedSearch('itm_old', { query: CONTRACT_QUERY, searchProfile: 'contracts', maxResults: 2 })
    );
    expect(result.text).toContain('<document id=');
    const [asked] = searches();
    expect(asked.body?.filters ?? []).toEqual([]);
    expect(asked.query.sort).toBeUndefined();
    expect(asked.query.size).toBe('2');
  });

  test('Given a stored filter on a facet the profile no longer offers, when read, then it is refused as INVALID_REF and nothing is searched', async () => {
    const tampered = savedSearch('itm_tampered', {
      query: CONTRACT_QUERY,
      searchProfile: 'contracts',
      filters: [{ facet: 'secret.keyword', values: ['x'] }]
    });
    await expect(read(tampered)).rejects.toMatchObject({ code: 'INVALID_REF' });
    expect(searches()).toEqual([]);
  });

  test('Given a stored sort the browser does not offer, then the schema refuses it before it is stored', () => {
    const parsed = ifinderQueryKind.refSchema.safeParse({ query: 'x', sort: 'title' });
    expect(parsed.success).toBe(false);
  });
});

describe('The reader is checked on every read (C38)', () => {
  test('Given a saved search in a profile the admin no longer allows, when read, then INTEGRATION_SCOPE_NOT_ALLOWED and that profile is never sent', async () => {
    // `intranet` is neither iFinder's nor the installation's default, which
    // the allow-list always lets through.
    const item = savedSearch('itm_scope', {
      query: '*',
      searchProfile: 'intranet',
      filters: [{ facet: 'sourceName.keyword', values: ['Intranet'] }]
    });
    await read(item);
    expect(searches()).toHaveLength(1);
    expect(handler.cache.size).toBe(1);

    // The profile goes out of the allow-list: the cached answer is not served.
    configure({ allowedSearchProfiles: ['offers'] });
    iFinderSearchProfiles.reset();
    standIn.reset();
    standIn.useResultSet(corpus);
    await expect(read(item)).rejects.toMatchObject({ code: 'INTEGRATION_SCOPE_NOT_ALLOWED' });
    expect(searches()).toEqual([]);
    expect(standIn.requests.some(request => request.path.includes('/intranet/'))).toBe(false);
  });

  test('Given a reader whose groups do not grant iFinder, when read, then SOURCE_FORBIDDEN without a search', async () => {
    const item = savedSearch('itm_grant', {
      query: CONTRACT_QUERY,
      searchProfile: 'contracts',
      filters: TWO_FILTERS
    });
    await expect(read(item, BOB)).rejects.toMatchObject({
      code: 'SOURCE_FORBIDDEN',
      notGranted: true
    });
    expect(standIn.requests).toEqual([]);
  });
});

describe('The cache key (K8, C39)', () => {
  test('Given two items with equal query and different filters, when both are read, then two cache entries and two searches', async () => {
    const base = { query: CONTRACT_QUERY, searchProfile: 'contracts', maxResults: 2 };
    const first = savedSearch('itm_a', { ...base, filters: [TWO_FILTERS[0]] });
    const second = savedSearch('itm_b', { ...base, filters: [TWO_FILTERS[1]] });
    await read(first);
    await read(second);
    expect(searches()).toHaveLength(2);
    expect(handler.cache.size).toBe(2);
    // Read again: both come from the cache.
    await read(first);
    await read(second);
    expect(searches()).toHaveLength(2);
  });

  test('Given the same filters in two sorts, then two entries', async () => {
    const base = { query: CONTRACT_QUERY, searchProfile: 'contracts', maxResults: 2 };
    await read(savedSearch('itm_s1', { ...base, filters: TWO_FILTERS }));
    await read(savedSearch('itm_s2', { ...base, filters: TWO_FILTERS, sort: '-modificationDate' }));
    expect(handler.cache.size).toBe(2);
  });

  test('Given two users with one e-mail, then two keys; given no length or the default length, then one key', () => {
    const own = new IFinderHandler();
    const config = { query: 'q', filters: TWO_FILTERS, sort: 'relevance' };
    const local = own.getCacheKey({ ...config, user: { id: 'local-admin', email: 'a@x.example' } });
    const oidc = own.getCacheKey({ ...config, user: { id: 'oidc-123', email: 'a@x.example' } });
    expect(local).not.toBe(oidc);
    expect(local).not.toContain('a@x.example');
    const implicit = own.getCacheKey({ ...config, user: ADA });
    const explicit = own.getCacheKey({ ...config, user: ADA, maxLength: 10000, maxResults: 10 });
    expect(implicit).toBe(explicit);
    expect(own.getCacheKey({ ...config, user: ADA, maxLength: 5000 })).not.toBe(implicit);
  });
});

describe('Adding or changing a saved search (prepare)', () => {
  test('Given filters the profile offers, then the reference is accepted as it is', async () => {
    const ref = { query: 'x', searchProfile: 'contracts', filters: TWO_FILTERS };
    await expect(ifinderQueryKind.prepare(ref, { user: ADA })).resolves.toBeNull();
  });

  test('Given a filter on a facet the profile does not offer, then INVALID_REF with a pointer and no value', async () => {
    const ref = {
      query: 'x',
      searchProfile: 'contracts',
      filters: [TWO_FILTERS[0], { facet: 'secret.keyword', values: ['Geheim'] }]
    };
    const refused = await ifinderQueryKind.prepare(ref, { user: ADA }).catch(error => error);
    expect(refused.code).toBe('INVALID_REF');
    expect(refused.details.issues).toEqual([
      expect.objectContaining({ path: ['ref', 'filters', 1, 'facet'], code: 'UNKNOWN_FACET' })
    ]);
    expect(JSON.stringify(refused.details)).not.toContain('Geheim');
    expect(refused.message).not.toContain('secret');
  });

  test('Given iFinder cannot tell the profile facets, then the filters are accepted (soft check; the read checks again)', async () => {
    standIn.inject({ on: 'configuration', status: 503, times: Infinity });
    const ref = {
      query: 'x',
      searchProfile: 'contracts',
      filters: [{ facet: 'secret.keyword', values: ['x'] }]
    };
    await expect(ifinderQueryKind.prepare(ref, { user: ADA })).resolves.toBeNull();
  });

  test('Given a saved search without a name, then its default name holds the filter count, not the query (K4)', () => {
    const ref = { query: 'Geheimprojekt', filters: TWO_FILTERS };
    expect(ifinderQueryKind.describe(ref).name).toBe('iFinder search, 2 filters');
    expect(ifinderQueryKind.describe(ref, 'de').name).toBe('iFinder-Suche, 2 Filter');
    expect(savedSearchName({ query: 'Geheimprojekt' })).toBe('iFinder search');
    expect(JSON.stringify(ifinderQueryKind.describe(ref))).not.toContain('Geheimprojekt');
  });
});
