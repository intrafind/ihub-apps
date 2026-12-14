// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Filters on fields beyond the search profile's own facets ("+ Add filter",
 * plan S14): E3, E4 and the read of a saved search accept a facet that is a
 * profile facet or an entry of the profile's current E8 list, at most five
 * such fields in one request, and nothing else.
 *
 * Runs against the golden iFinder stand-in (`golden/surfaces/ifinderStandIn.js`),
 * which evaluates the filters iHub compiles and records what it was sent. Its
 * index is the S6a contract corpus with a field catalog that adds `language`
 * (every document is `de`), six custom fields, a date and an ACL field.
 */
import crypto from 'node:crypto';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserApp, post, fullFieldCatalog } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, CONTRACT_QUERY } = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { getItemText } = await import('../services/knowledge/ItemTextService.js');
const { createSourceManager } = await import('../sources/index.js');
const { ifinderQueryKind } = await import('../services/projects/kinds/linkKinds.js');

/** A text field with its `.keyword` twin, as iFinder's catalog writes it. */
const textField = name => ({
  type: 'text',
  full_text_search: name,
  filter: `${name}.keyword`,
  aggregation: `${name}.keyword`,
  sort: `${name}.keyword`
});

const CUSTOM = ['cust.f1', 'cust.f2', 'cust.f3', 'cust.f4', 'cust.f5', 'cust.f6'];

/** The contract corpus with fields to add. */
function corpusWithFields() {
  const corpus = contractCorpus();
  return {
    ...corpus,
    fieldCatalog: {
      ...fullFieldCatalog(),
      language: textField('language'),
      aclAllows: textField('aclAllows'),
      creationDate: {
        type: 'date',
        full_text_search: null,
        filter: 'creationDate',
        aggregation: 'creationDate',
        sort: 'creationDate'
      },
      ...Object.fromEntries(CUSTOM.map(name => [name, textField(name)]))
    }
  };
}

const corpus = corpusWithFields();
const standIn = await startIFinderStandIn({
  resultSet: corpus,
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });
const AS_ADA = { 'x-test-user': 'ada' };
const PROJECT = Object.freeze({ id: 'prj_addedfilters00000001', name: 'Added filters' });

const LANGUAGE_DE = Object.freeze({ facet: 'language.keyword', values: ['de'] });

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

function configure() {
  h.setPlatform({
    iFinder: {
      baseUrl: standIn.baseUrl,
      defaultSearchProfile: 'contracts',
      timeout: 5000
    }
  });
}

const search = body => post(app.url, '/documents/_search', body, AS_ADA);
const facetValues = (facetId, body) => post(app.url, `/facets/${facetId}/_search`, body, AS_ADA);
/** The searches the stand-in answered (configuration and catalog reads left out). */
const searches = () => standIn.requests.filter(request => request.path.endsWith('/_search'));
const sentFilters = request => (request.body?.filters ?? []).map(filter => filter.query);
const fieldReads = () => standIn.requests.filter(request => request.path.endsWith('/fields'));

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
  recorded = fakeMeter();
});

describe('E3 with an added filter', () => {
  test('Given language added and "de" ticked, when E3 runs, then iFinder gets the compiled filter and the search succeeds', async () => {
    const all = await search({ profileId: 'contracts', q: CONTRACT_QUERY, facets: false });
    const res = await search({
      profileId: 'contracts',
      q: CONTRACT_QUERY,
      filters: [LANGUAGE_DE],
      facets: false
    });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(all.body.total);
    expect(sentFilters(searches().at(-1))).toEqual(['(language.keyword:"de")']);

    const none = await search({
      profileId: 'contracts',
      q: CONTRACT_QUERY,
      filters: [{ facet: 'language.keyword', values: ['en'] }],
      facets: false
    });
    expect(none.status).toBe(200);
    expect(none.body.total).toBe(0);
  });

  test('Given a field id not in the E8 list (an ACL field, an unknown field), then E3 answers 400 UNKNOWN_FACET and iFinder is not searched', async () => {
    for (const facet of ['aclAllows.keyword', 'nowhere.keyword']) {
      const res = await search({
        profileId: 'contracts',
        filters: [{ facet, values: ['x'] }]
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors).toEqual([
        expect.objectContaining({ pointer: '/filters/0/facet', code: 'UNKNOWN_FACET' })
      ]);
    }
    expect(searches()).toEqual([]);
  });

  test('Given five added fields, then E3 searches; given six, then 400 VALIDATION_FAILED with TOO_MANY_ADDED_FIELDS at the sixth', async () => {
    const filters = CUSTOM.map(name => ({ facet: `${name}.keyword`, values: ['x'] }));
    const five = await search({ profileId: 'contracts', filters: filters.slice(0, 5) });
    expect(five.status).toBe(200);

    const six = await search({ profileId: 'contracts', filters });
    expect(six.status).toBe(400);
    expect(six.body.code).toBe('VALIDATION_FAILED');
    expect(six.body.errors).toEqual([
      expect.objectContaining({ pointer: '/filters/5/facet', code: 'TOO_MANY_ADDED_FIELDS' })
    ]);
    expect(six.body.detail).not.toContain('cust.f6');
    expect(searches()).toHaveLength(1);
  });

  test('Given an added date field, then a range compiles on it; values on it are FACET_KIND_MISMATCH', async () => {
    const res = await search({
      profileId: 'contracts',
      filters: [{ facet: 'creationDate', range: { from: '2025-01-01' } }],
      facets: false
    });
    expect(res.status).toBe(200);
    expect(sentFilters(searches().at(-1))).toEqual(['(creationDate:[2025-01-01 TO *])']);

    const wrong = await search({
      profileId: 'contracts',
      filters: [{ facet: 'creationDate', values: ['2025'] }]
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.errors[0].code).toBe('FACET_KIND_MISMATCH');
  });

  test('Given only profile facets, then the field catalog is not read for the filters', async () => {
    standIn.reset();
    standIn.useResultSet({ ...corpus, fieldCatalog: undefined });
    resetFieldCatalog();
    const res = await search({
      profileId: 'contracts',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      facets: false
    });
    expect(res.status).toBe(200);
    // E2's configuration read asks for the catalog once (to cut the fallback set); the
    // filters ask for nothing more.
    expect(fieldReads().length).toBeLessThanOrEqual(1);
  });

  test('Given the field catalog cannot be read, then an added filter is 503 SERVICE_UNAVAILABLE (retryable), nothing is searched, and the profile filters still work', async () => {
    standIn.useResultSet({ ...corpus, fieldCatalog: undefined });
    const added = await search({ profileId: 'contracts', filters: [LANGUAGE_DE] });
    expect(added.status).toBe(503);
    expect(added.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(added.headers.get('retry-after')).toBe('5');
    expect(added.body.errors).toBeUndefined();
    expect(searches()).toEqual([]);
    // Counted as an iFinder outage, like an iFinder 503; never as an invalid request.
    expect(recorded['ihub.ifinder.browser.requests'].map(([, labels]) => labels)).toEqual([
      expect.objectContaining({ 'ihub.ifinder.outcome': 'upstream_error' })
    ]);
    const own = await search({
      profileId: 'contracts',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      facets: false
    });
    expect(own.status).toBe(200);
  });

  test('Given the field catalog cannot be read and the body has another issue, then that issue is answered (400) without UNKNOWN_FACET', async () => {
    standIn.useResultSet({ ...corpus, fieldCatalog: undefined });
    const res = await search({
      profileId: 'contracts',
      filters: [LANGUAGE_DE, { facet: 'application.keyword', range: { from: '2025-01-01' } }]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ pointer: '/filters/1/range', code: 'FACET_KIND_MISMATCH' })
    ]);
  });

  test('Given a readable field catalog, then a field it does not offer stays 400 UNKNOWN_FACET', async () => {
    const res = await search({
      profileId: 'contracts',
      filters: [{ facet: 'nowhere.keyword', values: ['x'] }]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].code).toBe('UNKNOWN_FACET');
  });
});

describe('The added filters counter (ihub.ifinder.browser.added_filters)', () => {
  test('Given a search with an added terms and an added date filter, then each is counted once by its kind and never with the field', async () => {
    const res = await search({
      profileId: 'contracts',
      q: CONTRACT_QUERY,
      filters: [
        LANGUAGE_DE,
        { facet: 'creationDate', range: { to: '2030-01-01' } },
        { facet: 'application.keyword', values: ['PDF'] }
      ],
      facets: false
    });
    expect(res.status).toBe(200);
    expect(recorded['ihub.ifinder.browser.added_filters']).toEqual([
      [1, { 'ihub.ifinder.field_kind': 'terms' }],
      [1, { 'ihub.ifinder.field_kind': 'date' }]
    ]);
    expect(JSON.stringify(recorded)).not.toContain('language');
    expect(JSON.stringify(recorded)).not.toContain('creationDate');
  });

  test('Given the next page of a search with an added filter, then it is not counted again', async () => {
    const body = { profileId: 'contracts', q: CONTRACT_QUERY, filters: [LANGUAGE_DE], limit: 1 };
    const first = await search({ ...body, facets: false });
    expect(first.status).toBe(200);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const next = await search({ ...body, cursor: first.body.nextCursor });
    expect(next.status).toBe(200);
    expect(recorded['ihub.ifinder.browser.added_filters']).toHaveLength(1);
  });

  test('Given a search with profile facets only, or one refused, then nothing is counted', async () => {
    await search({
      profileId: 'contracts',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      facets: false
    });
    await search({
      profileId: 'contracts',
      filters: [{ facet: 'aclAllows.keyword', values: ['x'] }]
    });
    expect(recorded['ihub.ifinder.browser.added_filters']).toEqual([]);
  });
});

describe('E4 on an added field', () => {
  test('Given language added, when its values are asked for, then E4 lists them with counts', async () => {
    const res = await facetValues('language.keyword', {
      profileId: 'contracts',
      q: CONTRACT_QUERY
    });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([expect.objectContaining({ value: 'de', label: 'de' })]);
    expect(res.body.items[0].count).toBeGreaterThan(0);
  });

  test('Given another facet asked with an added filter, then the counts follow it', async () => {
    const res = await facetValues('application.keyword', {
      profileId: 'contracts',
      filters: [{ facet: 'language.keyword', values: ['en'] }]
    });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  test('Given a field that is not on the E8 list, then E4 answers 404 NOT_FOUND', async () => {
    for (const facetId of ['aclAllows.keyword', 'nowhere.keyword']) {
      const res = await facetValues(facetId, { profileId: 'contracts' });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
  });

  test('Given the field catalog cannot be read, then the values of an added field are 503 SERVICE_UNAVAILABLE and nothing is asked', async () => {
    standIn.useResultSet({ ...corpus, fieldCatalog: undefined });
    const res = await facetValues('language.keyword', { profileId: 'contracts' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.headers.get('retry-after')).toBe('5');
    expect(standIn.requests.filter(request => request.path.includes('/facets/'))).toEqual([]);
  });

  test('Given the field catalog cannot be read, then a profile facet with an added filter is 503, and a profile facet with profile filters is answered as before', async () => {
    standIn.useResultSet({ ...corpus, fieldCatalog: undefined });
    const added = await facetValues('application.keyword', {
      profileId: 'contracts',
      filters: [LANGUAGE_DE]
    });
    expect(added.status).toBe(503);
    expect(added.body.code).toBe('SERVICE_UNAVAILABLE');

    const own = await facetValues('application.keyword', {
      profileId: 'contracts',
      q: CONTRACT_QUERY,
      filters: [{ facet: 'application.keyword', values: ['PDF'] }]
    });
    expect(own.status).toBe(200);
    expect(own.body.items.length).toBeGreaterThan(0);
  });

  test('Given an added date field, then E4 has no values to list (FACET_KIND_MISMATCH at /facetId)', async () => {
    const res = await facetValues('creationDate', { profileId: 'contracts' });
    expect(res.status).toBe(400);
    expect(res.body.errors[0]).toMatchObject({ pointer: '/facetId', code: 'FACET_KIND_MISMATCH' });
  });
});

describe('A saved search with an added filter', () => {
  /** A saved search item as the store holds it. */
  const savedSearch = (id, ref) => ({
    id,
    kind: 'ifinder-query',
    storage: 'link',
    status: 'ready',
    name: 'Search',
    ref
  });
  const read = item => getItemText(PROJECT, item, { user: ADA, chatId: 'chat-added-filters' });

  beforeEach(() => {
    createSourceManager().getHandler('ifinder').cache.clear();
  });

  test('Given a saved search with an added filter, when it is read, then the compiled filter equals E3 (request golden)', async () => {
    const filters = [LANGUAGE_DE, { facet: 'application.keyword', values: ['PDF'] }];
    const e3 = await search({ profileId: 'contracts', q: CONTRACT_QUERY, filters, facets: false });
    expect(e3.status).toBe(200);
    const browser = sentFilters(searches().at(-1));
    standIn.reset();
    standIn.useResultSet(corpus);

    await read(
      savedSearch('itm_added', {
        query: CONTRACT_QUERY,
        searchProfile: 'contracts',
        maxResults: 3,
        filters
      })
    );
    const [item] = searches();
    expect(sentFilters(item)).toEqual(browser);
    expect(browser).toEqual(['(language.keyword:"de")', '(application.keyword:"PDF")']);
  });

  test('Given a saved search whose added field has left the catalog, when it is read, then it is refused as INVALID_REF and nothing is searched', async () => {
    const refused = await read(
      savedSearch('itm_gone', {
        query: CONTRACT_QUERY,
        searchProfile: 'contracts',
        filters: [{ facet: 'retired.keyword', values: ['x'] }]
      })
    ).catch(error => error);
    expect(refused.code).toBe('INVALID_REF');
    expect(searches()).toEqual([]);
  });

  test('Given a saved search with an added filter and a catalog that cannot be read, when it is read, then the read fails and nothing is searched', async () => {
    standIn.useResultSet({ ...corpus, fieldCatalog: undefined });
    const refused = await read(
      savedSearch('itm_unknown', {
        query: CONTRACT_QUERY,
        searchProfile: 'contracts',
        filters: [LANGUAGE_DE]
      })
    ).catch(error => error);
    expect(refused).toBeInstanceOf(Error);
    expect(refused.code).not.toBe('INVALID_REF');
    expect(searches()).toEqual([]);
  });

  test('Given an added filter, when the saved search is added, then the check of its filters takes it; six added fields are refused', async () => {
    const ctx = { user: ADA };
    const ok = { query: 'x', searchProfile: 'contracts', filters: [LANGUAGE_DE] };
    await expect(ifinderQueryKind.prepare(ok, ctx)).resolves.toBeNull();
    const six = {
      query: 'x',
      searchProfile: 'contracts',
      filters: CUSTOM.map(name => ({ facet: `${name}.keyword`, values: ['x'] }))
    };
    await expect(ifinderQueryKind.prepare(six, ctx)).rejects.toMatchObject({
      code: 'INVALID_REF'
    });
  });
});
