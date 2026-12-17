// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * E8 `GET /api/integrations/ifinder/profiles/{profileId}/fields` (plan S14,
 * decision 2.4-17): the fields a user can add as a filter beyond the search
 * profile's own facets, from iFinder's field catalog.
 *
 * The route runs in a real express app on a real socket against the browser
 * stand-in (`helpers/ifinderBrowserApp.js`), which answers the configuration
 * action and the field catalog with what a test sets and counts each call.
 */
const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const BOB = { id: 'user-bob', name: 'Bob', email: 'bob@example.com', groups: ['noifinder'] };
const h = await createHarness({ users: [ADA, BOB] });

const { startBrowserStandIn, startBrowserApp, get, configurationOf, source, facetConfig } =
  await import('./helpers/ifinderBrowserApp.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

const standIn = await startBrowserStandIn();
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA, bob: BOB } });

const PROBLEM = 'application/problem+json';
const AS_ADA = { 'x-test-user': 'ada' };

/** One catalog entry as iFinder's `FieldsController` writes it. */
const field = (type, { search = null, filter = null, aggregation = null, sort = null } = {}) => ({
  type,
  full_text_search: search,
  filter,
  aggregation,
  sort
});
/** A text field with its `.keyword` twin, as iFinder indexes most fields. */
const textField = name =>
  field('text', {
    search: name,
    filter: `${name}.keyword`,
    aggregation: `${name}.keyword`,
    sort: `${name}.keyword`
  });

/**
 * A catalog of the `contracts` installation: the profile's own facets, two
 * fields to add (`languages`, `cust.region`), a date (`creationDate`), and
 * what is never offered: ACLs, permissions, a meta field, a number, a folder
 * tree, a field without aggregation.
 */
function catalog() {
  return {
    sourceName: textField('sourceName'),
    application: textField('application'),
    creators: textField('creators'),
    languages: textField('languages'),
    'cust.region': textField('cust.region'),
    navigationTree: field('tree_keyword', {
      filter: 'navigationTree',
      aggregation: 'navigationTree'
    }),
    modificationDate: field('date', {
      filter: 'modificationDate',
      aggregation: 'modificationDate',
      sort: 'modificationDate'
    }),
    creationDate: field('date', {
      filter: 'creationDate',
      aggregation: 'creationDate',
      sort: 'creationDate'
    }),
    title: field('text', { search: 'title' }),
    aclAllows: textField('aclAllows'),
    aclAllowsFolder_2: field('keyword', {
      filter: 'aclAllowsFolder_2',
      aggregation: 'aclAllowsFolder_2'
    }),
    permissions: textField('permissions'),
    _id: field('keyword', { filter: '_id', aggregation: '_id' }),
    contentLength: field('long', { filter: 'contentLength', aggregation: 'contentLength' })
  };
}

/** `contracts` with its own facets; iFinder labels `cust.region` in German. */
function configuration() {
  return configurationOf(
    [
      source('contracts', 'Verträge (SharePoint)', {
        isDefault: true,
        facets: facetConfig({
          standard: ['sourceName.keyword', 'application.keyword', 'creators.keyword'],
          hierarchical: ['navigationTree'],
          dateFilter: ['modificationDate']
        })
      }),
      source('intranet', 'Intranet (English)', {
        facets: facetConfig({ standard: ['sourceName.keyword'] })
      })
    ],
    { translations: { 'ifs.filter.cust.region': { label_de_DE: 'Region' } } }
  );
}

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

const LEVELS = ['error', 'warn', 'info', 'debug'];
const records = [];
const originalLogger = {};

function configure(iFinder = {}) {
  h.setPlatform({
    iFinder: {
      baseUrl: standIn.url,
      defaultSearchProfile: 'contracts',
      timeout: 5000,
      ...iFinder
    }
  });
}

const fields = (profileId, query = '?lang=de', headers = AS_ADA) =>
  get(app.url, `/profiles/${profileId}/fields${query}`, headers);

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
  standIn.state.configuration = configuration();
  standIn.state.fields = catalog();
  configure();
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
});

describe('E8 lists the fields to add', () => {
  test('Given a profile with its own facets and a catalog with more fields, when the user reads E8 in German, then the other filterable fields come back labelled and sorted, without the profile facets, the denylist and what a filter cannot name', async () => {
    const res = await fields('contracts');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        { id: 'creationDate', label: 'creationDate', kind: 'date' },
        { id: 'cust.region.keyword', label: 'Region', kind: 'terms' },
        { id: 'languages.keyword', label: 'Sprache', kind: 'terms' }
      ]
    });
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(res.headers.get('etag')).toMatch(/^"/);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'fields', 'ihub.ifinder.outcome': 'ok' }
    ]);
  });

  test('Given English, then iHub labels a known field and the rest is the field without .keyword', async () => {
    const res = await fields('contracts', '?lang=en');
    expect(res.body.items).toEqual([
      { id: 'creationDate', label: 'creationDate', kind: 'date' },
      { id: 'cust.region.keyword', label: 'cust.region', kind: 'terms' },
      { id: 'languages.keyword', label: 'Language', kind: 'terms' }
    ]);
  });

  test('Given a profile with fewer facets, then the fields it lacks are offered, the date included', async () => {
    const res = await fields('intranet', '?lang=en');
    expect(res.status).toBe(200);
    // Sorted by label: Author, creationDate, cust.region, File type, Language, Modified.
    expect(res.body.items.map(item => [item.id, item.kind])).toEqual([
      ['creators.keyword', 'terms'],
      ['creationDate', 'date'],
      ['cust.region.keyword', 'terms'],
      ['application.keyword', 'terms'],
      ['languages.keyword', 'terms'],
      ['modificationDate', 'date']
    ]);
  });

  test('Given E2 read the catalog, when E8 is read twice, then iFinder was asked for the catalog once (the cache of profileConfig.js, FIELD_CATALOG_TTL_MS)', async () => {
    expect((await get(app.url, '/profiles/contracts', AS_ADA)).status).toBe(200);
    expect((await fields('contracts')).status).toBe(200);
    expect((await fields('intranet')).status).toBe(200);
    expect(standIn.count('fields')).toBe(1);
  });

  test('Given a list the caller holds, when it sends If-None-Match with its ETag, then the answer is 304', async () => {
    const first = await fields('contracts');
    const again = await fields('contracts', '?lang=de', {
      ...AS_ADA,
      'if-none-match': first.headers.get('etag')
    });
    expect(again.status).toBe(304);
  });
});

describe('E8 when iFinder cannot tell', () => {
  test('Given the catalog read fails, then the list is empty, not an error, it is checked again every time, and the outcome is fallback', async () => {
    standIn.state.fields = 500;
    const res = await fields('contracts');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'fields', 'ihub.ifinder.outcome': 'fallback' }
    ]);
    // Not kept: the next read asks again and lists the fields.
    standIn.state.fields = catalog();
    expect((await fields('contracts')).body.items).toHaveLength(3);
  });

  test('Given iFinder refuses the user its configuration (403), then the catalog is not asked (C12) and the list is empty', async () => {
    standIn.state.configuration = 403;
    const res = await fields('contracts');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
    expect(standIn.count('fields')).toBe(0);
  });

  test('Given a catalog with nothing left to add, then the list is empty and the outcome is empty', async () => {
    standIn.state.fields = { sourceName: textField('sourceName') };
    const res = await fields('contracts');
    expect(res.body).toEqual({ items: [] });
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'fields', 'ihub.ifinder.outcome': 'empty' }
    ]);
  });
});

describe('E8 has the gates of E2', () => {
  test('Given an anonymous caller, then 401 AUTH_REQUIRED', async () => {
    const res = await get(app.url, '/profiles/contracts/fields');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.body.code).toBe('AUTH_REQUIRED');
  });

  test('Given no iFinder installation, then 404 INTEGRATION_NOT_CONFIGURED and iFinder is not asked', async () => {
    configure({ baseUrl: '' });
    const res = await fields('contracts');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('INTEGRATION_NOT_CONFIGURED');
    expect(standIn.state.requests).toEqual([]);
  });

  test('Given a user whose groups do not grant iFinder, then 403 INTEGRATION_NOT_GRANTED and iFinder is not asked', async () => {
    const res = await fields('contracts', '', { 'x-test-user': 'bob' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_NOT_GRANTED');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'fields', 'ihub.ifinder.outcome': 'not_granted' }
    ]);
    expect(standIn.state.requests).toEqual([]);
  });

  test('Given a profile that is not in the caller list, then 403 INTEGRATION_SCOPE_NOT_ALLOWED with details.available, and the catalog is not asked', async () => {
    const res = await fields('secret-board-minutes');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(res.body.details).toEqual({ available: ['contracts', 'intranet'] });
    expect(res.body.detail).not.toContain('secret-board-minutes');
    expect(standIn.count('fields')).toBe(0);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'fields', 'ihub.ifinder.outcome': 'scope_denied' }
    ]);
  });

  test('Given a profile id with a control character, then 400 VALIDATION_FAILED at /profileId', async () => {
    const res = await fields('con%01tracts');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors[0].pointer).toBe('/profileId');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'fields', 'ihub.ifinder.outcome': 'invalid_request' }
    ]);
  });
});

describe('E8 privacy', () => {
  test('No metric label and no log line names a field, a label, the profile or the user', async () => {
    standIn.state.fields = 500;
    await fields('contracts');
    standIn.state.fields = catalog();
    resetFieldCatalog();
    await fields('contracts');
    const signals = JSON.stringify([recorded, records.map(record => record.args)]);
    for (const secret of [
      'cust.region',
      'languages',
      'creationDate',
      'Region',
      'contracts',
      'user-ada',
      'ada@example.com'
    ]) {
      expect(signals).not.toContain(secret);
    }
  });
});
