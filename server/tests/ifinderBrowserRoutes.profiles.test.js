// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The profile routes of the iFinder project browser (plan 4.2 E1 and E2, slice S2):
 *
 * - E1 `GET /api/integrations/ifinder/profiles`: the profiles the user may
 *   browse; a failed read of iFinder's configuration is not an error;
 * - E2 `GET /api/integrations/ifinder/profiles/{profileId}`: a profile's
 *   facets and sort orders, with an ETag.
 *
 * The routes run in a real express app on a real socket against a stand-in
 * iFinder, and their answers are compared with the S6a contract fixtures in
 * `tests/fixtures/ifinder-browser/`.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CONTRACT = path.join(here, '../../tests/fixtures/ifinder-browser');
const fixture = name => JSON.parse(fs.readFileSync(path.join(CONTRACT, name), 'utf8'));
const LEGACY = JSON.parse(
  fs.readFileSync(
    path.join(here, 'fixtures/ifinder/getconfiguration/legacy-facet-names.json'),
    'utf8'
  )
);
delete LEGACY._source;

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

const {
  startBrowserStandIn,
  startBrowserApp,
  get,
  configurationOf,
  source,
  facetConfig,
  b64,
  MOUNT
} = await import('./helpers/ifinderBrowserApp.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { default: iFinderScopes } = await import('../services/integrations/scopes/iFinderScopes.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { IFinderError } = await import('../services/integrations/ifinder/IFinderError.js');
const { recordTreeOutcome } = await import('../services/integrations/iFinderFacetEntries.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { isListedCorsOrigin } = await import('../utils/corsOrigins.js');

const standIn = await startBrowserStandIn();
const app = await startBrowserApp({
  router,
  errorHandler,
  users: { ada: ADA, bob: BOB, rita: RITA }
});

const PROBLEM = 'application/problem+json';
const AS_ADA = { 'x-test-user': 'ada' };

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

/**
 * The warnings and errors about a request: not the one of the models cache,
 * which this bare app never loads.
 */
const aboutRequests = () =>
  records.filter(({ args }) => !/Models cache not initialized/.test(String(args[0])));

/** Point the installation at the stand-in; `iFinder` adds to its settings. */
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
  configure();
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
});

describe('E1 GET /api/integrations/ifinder/profiles', () => {
  test('Given iFinder lists three profiles and no folder call failed, when the user lists them, then the answer is profiles.json (capabilities.tree true)', async () => {
    const res = await get(app.url, '/profiles?lang=de', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(fixture('profiles.json'));
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'ok' }
    ]);
  });

  test('Given the folder view of this installation failed (S4b), when the user lists the profiles, then the answer is profiles-no-tree.json', async () => {
    recordTreeOutcome(standIn.url, false);
    const res = await get(app.url, '/profiles?lang=de', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(fixture('profiles-no-tree.json'));
  });

  test.each([
    ['profiles.json', {}, null],
    ['profiles-fixed.json', { allowUserSearchProfileChange: false }, null],
    [
      'profiles-single.json',
      { defaultSearchProfile: 'intranet' },
      configurationOf([source('intranet', 'Intranet (English)', { isDefault: true })])
    ],
    ['profiles-hint-forbidden.json', { allowedSearchProfiles: ['offers', 'intranet'] }, 403]
  ])(
    'Given the case of %s, when the user lists the profiles, then the answer is the fixture',
    async (name, settings, configuration) => {
      configure(settings);
      if (configuration !== null) standIn.state.configuration = configuration;
      const res = await get(app.url, '/profiles', AS_ADA);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(fixture(name));
    }
  );

  test('Given iFinder fails to answer the configuration, when the user lists the profiles, then the configured default is listed with hint unavailable, not an error', async () => {
    standIn.state.configuration = 500;
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      items: [{ id: 'contracts', name: 'contracts', isDefault: true }],
      defaultProfile: 'contracts',
      hint: 'unavailable',
      source: 'configured-default'
    });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'fallback' }
    ]);
  });
});

/**
 * Which profile E1 names as the default, in the searchbar's order
 * (`SearchProfiles.ts:218-244`): the user's own choice, the `defaultSource`
 * block, when it names a listed profile; otherwise the administrator's default,
 * the source marked `isDefault`; otherwise the first source.
 *
 * The installation's `defaultSearchProfile` comes between the user's choice and
 * the administrator's default when it is listed (the order of 2026-12-05,
 * `ifinder/defaultCandidates.js`), so these cases name one that iFinder does
 * not list; the next block covers it.
 */
describe('E1 default profile: the user default, then the administrator default, then the first', () => {
  const PROFILES = [
    source('contracts', 'Verträge', { isDefault: true }),
    source('offers', 'Angebote'),
    source('intranet', 'Intranet (English)')
  ];
  const defaultsOf = body => body.items.filter(item => item.isDefault).map(item => item.id);

  beforeEach(() => configure({ defaultSearchProfile: 'not-listed' }));

  test('Given the user chose the second profile in iFinder (defaultSource), when the user lists the profiles, then defaultProfile and the one isDefault item are the second profile', async () => {
    standIn.state.configuration = configurationOf(PROFILES, { defaultSource: b64('offers') });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('ifinder');
    expect(res.body.defaultProfile).toBe('offers');
    expect(defaultsOf(res.body)).toEqual(['offers']);
    expect(JSON.stringify(aboutRequests())).not.toContain('offers');
  });

  test('Given a defaultSource that names a profile iFinder does not list, when the user lists the profiles, then the source marked isDefault is the default', async () => {
    standIn.state.configuration = configurationOf(PROFILES, { defaultSource: b64('archive') });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body.defaultProfile).toBe('contracts');
    expect(defaultsOf(res.body)).toEqual(['contracts']);
  });

  test('Given no defaultSource block and no source marked isDefault, when the user lists the profiles, then the first source is the default', async () => {
    standIn.state.configuration = configurationOf(
      [source('offers', 'Angebote'), source('intranet', 'Intranet (English)')],
      { defaultSource: null }
    );
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body.defaultProfile).toBe('offers');
    expect(defaultsOf(res.body)).toEqual(['offers']);
  });

  test('Given a defaultSource the allow-list does not offer, when the user lists the profiles, then the default is chosen among the offered ones: the source marked isDefault, not the first', async () => {
    configure({
      defaultSearchProfile: 'not-listed',
      allowedSearchProfiles: ['intranet', 'contracts']
    });
    standIn.state.configuration = configurationOf(
      [
        source('intranet', 'Intranet (English)'),
        source('contracts', 'Verträge', { isDefault: true }),
        source('offers', 'Angebote')
      ],
      { defaultSource: b64('offers') }
    );
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.body.items.map(item => item.id)).toEqual(['intranet', 'contracts']);
    expect(res.body.defaultProfile).toBe('contracts');
    expect(defaultsOf(res.body)).toEqual(['contracts']);
  });

  test('Given neither the defaultSource nor the isDefault source is offered, when the user lists the profiles, then the first offered profile is the default', async () => {
    configure({ defaultSearchProfile: 'not-listed', allowedSearchProfiles: ['intranet'] });
    standIn.state.configuration = configurationOf(PROFILES, { defaultSource: b64('offers') });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.body.defaultProfile).toBe('intranet');
    expect(defaultsOf(res.body)).toEqual(['intranet']);
  });

  test('Given an empty defaultSource (the user chose none), when the user lists the profiles, then it is ignored and the source marked isDefault is the default', async () => {
    standIn.state.configuration = configurationOf(
      [source('offers', 'Angebote'), source('contracts', 'Verträge', { isDefault: true })],
      { defaultSource: '' }
    );
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body.defaultProfile).toBe('contracts');
    expect(defaultsOf(res.body)).toEqual(['contracts']);
  });
});

/**
 * The order of 2026-12-05 (`ifinder/defaultCandidates.js`): the enforced
 * profile, the user's own iFinder choice, the installation's
 * `defaultSearchProfile`, iFinder's administrator default, the first. The
 * browser lists without an app, so the app's pin and default do not apply here
 * (`ifinder-default-profile-order.test.js` covers them).
 */
describe('E1 default profile: the user choice before the installation default (2026-12-05)', () => {
  const PROFILES = [
    source('contracts', 'Verträge', { isDefault: true }),
    source('offers', 'Angebote'),
    source('intranet', 'Intranet (English)')
  ];
  const defaultsOf = body => body.items.filter(item => item.isDefault).map(item => item.id);

  test('Given the installation default and the user choice are both listed, when the user lists the profiles, then the user choice is the default', async () => {
    configure({ defaultSearchProfile: 'intranet' });
    standIn.state.configuration = configurationOf(PROFILES, { defaultSource: b64('offers') });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ defaultProfile: 'offers', fixed: false, source: 'ifinder' });
    expect(defaultsOf(res.body)).toEqual(['offers']);
  });

  test('Given users may not change the profile, when the user chose another profile in iFinder, then the installation default is the default and fixed', async () => {
    configure({ defaultSearchProfile: 'intranet', allowUserSearchProfileChange: false });
    standIn.state.configuration = configurationOf(PROFILES, { defaultSource: b64('offers') });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.body).toMatchObject({ defaultProfile: 'intranet', fixed: true });
    expect(res.body.items.map(item => item.id)).toEqual(['intranet']);
  });

  test("Given a user choice iHub's allow-list does not offer, when the user lists the profiles, then the installation default is the default, not iFinder's administrator default", async () => {
    configure({ defaultSearchProfile: 'intranet', allowedSearchProfiles: ['contracts'] });
    standIn.state.configuration = configurationOf(PROFILES, { defaultSource: b64('offers') });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.body.items.map(item => item.id)).toEqual(['contracts', 'intranet']);
    expect(res.body.defaultProfile).toBe('intranet');
    expect(defaultsOf(res.body)).toEqual(['intranet']);
  });

  test('Given an undecodable defaultSource, when the user lists the profiles, then it is skipped and the installation default is the default', async () => {
    configure({ defaultSearchProfile: 'intranet' });
    standIn.state.configuration = configurationOf(PROFILES, { defaultSource: '%%%' });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.body.defaultProfile).toBe('intranet');
  });
});

describe('E1 with a pinned profile', () => {
  test('Given the installation pins a profile iFinder does not list for the user, when the user lists the profiles, then it is offered, fixed, as the configured one (configured-default, no-profiles), not as the user own', async () => {
    configure({ allowUserSearchProfileChange: false, defaultSearchProfile: 'archive' });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      items: [{ id: 'archive', name: 'archive', isDefault: true }],
      defaultProfile: 'archive',
      fixed: true,
      source: 'configured-default',
      hint: 'no-profiles'
    });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'fallback' }
    ]);
  });

  test('Given the installation pins a profile iFinder lists, when the user lists the profiles, then it is the user own (source ifinder, no hint)', async () => {
    configure({ allowUserSearchProfileChange: false, defaultSearchProfile: 'offers' });
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.body).toMatchObject({ fixed: true, source: 'ifinder', hint: null });
    expect(res.body.items.map(item => item.id)).toEqual(['offers']);
  });
});

describe('E2 GET /api/integrations/ifinder/profiles/{profileId}', () => {
  test('Given a profile with its own facetConfig (iFinder 6.x), when the user reads it in German, then the answer is profile-config.json: facets, kinds and labels with source ifinder', async () => {
    const res = await get(app.url, '/profiles/contracts?lang=de', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(fixture('profile-config.json'));
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'ok' }
    ]);
    expect(labelsOf('ihub.ifinder.profile_config.fallbacks')).toEqual([]);
  });

  // Security L4 (S4a review): a field no filter can name is never offered as
  // a facet (`filterCompiler.js` `isCompilableField`).
  test('Given a profile whose facetConfig lists _index, _id and OR among its facets, when the user reads it, then they are left out and the others kept, in order, with source ifinder', async () => {
    standIn.state.configuration = configurationOf([
      source('contracts', 'Verträge (SharePoint)', {
        isDefault: true,
        facets: facetConfig({
          standard: ['_index', 'application.keyword', 'OR', 'creators.keyword', '_id', 'AND']
        })
      })
    ]);
    const res = await get(app.url, '/profiles/contracts?lang=en', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('ifinder');
    expect(res.body.facets.map(facet => facet.id)).toEqual([
      'application.keyword',
      'creators.keyword'
    ]);
  });

  test('Given a profile without a facet block, when the user reads it in English, then the answer is profile-config-fallback.json and the fallback counter rises by 1 (unavailable)', async () => {
    const res = await get(app.url, '/profiles/offers?lang=en', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(fixture('profile-config-fallback.json'));
    expect(recorded['ihub.ifinder.profile_config.fallbacks']).toEqual([
      [1, { 'ihub.ifinder.fallback_reason': 'unavailable' }]
    ]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'fallback' }
    ]);
  });

  test('Given iFinder refuses the configuration (403), when the user reads the default profile, then the fallback facets come with reason forbidden and the counter rises by 1', async () => {
    standIn.state.configuration = 403;
    const res = await get(app.url, '/profiles/contracts?lang=en', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 'contracts',
      source: 'fallback',
      fallbackReason: 'forbidden',
      facets: fixture('profile-config-fallback.json').facets
    });
    expect(recorded['ihub.ifinder.profile_config.fallbacks']).toEqual([
      [1, { 'ihub.ifinder.fallback_reason': 'forbidden' }]
    ]);
  });

  test('Given a profile whose facets use the legacy _facet.* names, when the user reads it, then the fallback facets come with reason legacy_facets and the counter rises by 1', async () => {
    configure({ defaultSearchProfile: 'ifall' });
    standIn.state.configuration = LEGACY;
    const res = await get(app.url, '/profiles/ifall?lang=en', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 'ifall', name: 'Global', source: 'fallback' });
    expect(res.body.fallbackReason).toBe('legacy_facets');
    expect(recorded['ihub.ifinder.profile_config.fallbacks']).toEqual([
      [1, { 'ihub.ifinder.fallback_reason': 'legacy_facets' }]
    ]);
  });

  test('Given a profile whose facetConfig is not an object, when the user reads it, then the fallback facets come with reason unreadable', async () => {
    standIn.state.configuration = configurationOf([
      source('contracts', 'Verträge (SharePoint)', { isDefault: true, facets: 'standard' })
    ]);
    const res = await get(app.url, '/profiles/contracts', AS_ADA);
    expect(res.body).toMatchObject({ source: 'fallback', fallbackReason: 'unreadable' });
    expect(recorded['ihub.ifinder.profile_config.fallbacks']).toEqual([
      [1, { 'ihub.ifinder.fallback_reason': 'unreadable' }]
    ]);
  });

  test('Given a profile id that is not in the caller list, when the user reads it, then the answer is 403 INTEGRATION_SCOPE_NOT_ALLOWED with details.available', async () => {
    const res = await get(app.url, '/profiles/secret-board-minutes', AS_ADA);
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(problemOf(res.body)).toEqual(
      problemOf(fixture('errors/integration-scope-not-allowed.json'))
    );
    expect(res.body.detail).not.toContain('secret-board-minutes');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'scope_denied' }
    ]);
  });

  test('Given the configured default only (iFinder unavailable) and an id outside it, when the user reads that id, then it is refused rather than passed unchecked', async () => {
    standIn.state.configuration = 500;
    const res = await get(app.url, '/profiles/offers', AS_ADA);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(res.body.details).toEqual({ available: ['contracts'] });
  });

  test.each([
    ['a control character', encodeURIComponent('contracts\u0001')],
    ['201 characters', 'p'.repeat(201)]
  ])(
    'Given a profile id with %s, when the user reads it, then the answer is 400 VALIDATION_FAILED at /profileId',
    async (_label, id) => {
      const res = await get(app.url, `/profiles/${id}`, AS_ADA);
      expect(res.status).toBe(400);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors[0].pointer).toBe('/profileId');
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'invalid_request' }
      ]);
    }
  );

  test('Given a profile configuration the caller holds, when it sends If-None-Match with its ETag, then the answer is 304', async () => {
    const first = await get(app.url, '/profiles/contracts?lang=de', AS_ADA);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^".+"$/);
    expect(first.headers.get('cache-control')).toBe('private, max-age=300');

    const second = await get(app.url, '/profiles/contracts?lang=de', {
      ...AS_ADA,
      'If-None-Match': etag
    });
    expect(second.status).toBe(304);
    expect(second.headers.get('etag')).toBe(etag);

    const english = await get(app.url, '/profiles/contracts?lang=en', {
      ...AS_ADA,
      'If-None-Match': etag
    });
    expect(english.status).toBe(200);
    expect(english.headers.get('etag')).not.toBe(etag);
  });

  test('Given a profile answered with the fallback facets, when the user reads it, then it says private, no-cache and keeps its ETag, which still answers 304', async () => {
    const first = await get(app.url, '/profiles/offers', AS_ADA);
    expect(first.body.source).toBe('fallback');
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^".+"$/);
    const second = await get(app.url, '/profiles/offers', { ...AS_ADA, 'If-None-Match': etag });
    expect(second.status).toBe(304);
    expect(second.headers.get('cache-control')).toBe('private, no-cache');
  });

  test('Given the profile list, when the user reads it, then it says private, no-cache', async () => {
    const res = await get(app.url, '/profiles', AS_ADA);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
  });
});

describe('the gate and the limiter of the browser routes', () => {
  test('Given 120 calls of one user within a minute, when the 121st comes, then it is 429 RATE_LIMITED with Retry-After', async () => {
    const asRita = { 'x-test-user': 'rita' };
    for (let n = 0; n < 120; n += 1) {
      const res = await get(app.url, n % 2 ? '/profiles' : '/profiles/contracts', asRita);
      expect(res.status).toBe(200);
    }
    const refused = await get(app.url, '/profiles', asRita);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('content-type')).toContain(PROBLEM);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(problemOf(refused.body)).toEqual(problemOf(fixture('errors/rate-limited.json')));
    expect(labelsOf('ihub.ifinder.browser.requests').at(-1)).toEqual({
      'ihub.ifinder.operation': 'profiles',
      'ihub.ifinder.outcome': 'rate_limited'
    });
    // Another user has a budget of their own.
    expect((await get(app.url, '/profiles', AS_ADA)).status).toBe(200);
  });

  test('Given an anonymous caller, when it lists the profiles, then the answer is 401 AUTH_REQUIRED as problem+json, before anything else', async () => {
    configure({ baseUrl: '' });
    const res = await get(app.url, '/profiles');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/auth-required.json')));
  });

  test('Given no iFinder installation, when a user with or without the grant reads a profile (E2), then the answer is 404 INTEGRATION_NOT_CONFIGURED as problem+json', async () => {
    configure({ baseUrl: '' });
    for (const user of ['ada', 'bob']) {
      const res = await get(app.url, '/profiles/contracts', { 'x-test-user': user });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(problemOf(res.body)).toEqual(
        problemOf(fixture('errors/integration-not-configured.json'))
      );
      expect(res.body.detail).toBe('iFinder is not configured.');
    }
    expect(standIn.state.requests).toEqual([]);
  });

  test('Given iFinder is configured, when a user whose groups do not grant it lists the profiles, then the answer is 403 INTEGRATION_NOT_GRANTED as problem+json', async () => {
    const res = await get(app.url, '/profiles', { 'x-test-user': 'bob' });
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/integration-not-granted.json')));
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'not_granted' }
    ]);
    expect(standIn.state.requests).toEqual([]);
  });

  test('Given a credentialed request from an origin the CORS allow-list does not name, then it is refused with 403 FORBIDDEN', async () => {
    const res = await get(app.url, '/profiles', {
      ...AS_ADA,
      Origin: 'https://evil.example.com',
      'Sec-Fetch-Site': 'cross-site'
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'forbidden' }
    ]);
    expect(standIn.state.requests).toEqual([]);
  });

  test('Given an origin the allow-list does not name, when iFinder is not configured or the user has no grant, then the answer is still 403 FORBIDDEN: the Origin check runs first', async () => {
    const foreign = { Origin: 'https://evil.example.com', 'Sec-Fetch-Site': 'cross-site' };
    configure({ baseUrl: '' });
    const notConfigured = await get(app.url, '/profiles', { ...AS_ADA, ...foreign });
    configure();
    const notGranted = await get(app.url, '/profiles/contracts', {
      'x-test-user': 'bob',
      ...foreign
    });
    expect([notConfigured.status, notConfigured.body.code]).toEqual([403, 'FORBIDDEN']);
    expect([notGranted.status, notGranted.body.code]).toEqual([403, 'FORBIDDEN']);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'forbidden' },
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'forbidden' }
    ]);
    expect(labelsOf('ihub.security.events')).toEqual([
      { 'security.event': 'cross_origin_refused' },
      { 'security.event': 'cross_origin_refused' }
    ]);
  });

  test.each([['cross-site'], ['same-site'], ['Cross-Site']])(
    'Given no Origin and Sec-Fetch-Site %s, when the user lists the profiles, then it is refused with 403 FORBIDDEN like an unlisted origin',
    async site => {
      const res = await get(app.url, '/profiles', { ...AS_ADA, 'Sec-Fetch-Site': site });
      expect(res.status).toBe(403);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(labelsOf('ihub.security.events')).toEqual([
        { 'security.event': 'cross_origin_refused' }
      ]);
      expect(standIn.state.requests).toEqual([]);
    }
  );

  test.each([['same-origin'], ['none'], [undefined]])(
    'Given no Origin and Sec-Fetch-Site %s, when the user lists the profiles, then it passes',
    async site => {
      const res = await get(app.url, '/profiles', {
        ...AS_ADA,
        ...(site ? { 'Sec-Fetch-Site': site } : {})
      });
      expect(res.status).toBe(200);
    }
  );

  test('Given an allow-list that names the opaque origin "null", when a request comes with Origin null, then it is still refused: "null" names no host', async () => {
    h.platform.cors = { origin: ['null', 'https://intranet.example.com'] };
    h.configCache.setCacheEntry('config/platform.json', h.platform);
    try {
      const res = await get(app.url, '/profiles', {
        ...AS_ADA,
        Origin: 'null',
        'Sec-Fetch-Site': 'cross-site'
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(isListedCorsOrigin('null', h.platform.cors)).toBe(false);
      expect(isListedCorsOrigin(' NULL ', h.platform.cors)).toBe(false);
      expect(isListedCorsOrigin('https://intranet.example.com', h.platform.cors)).toBe(true);
    } finally {
      delete h.platform.cors;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
    }
  });

  test('Given an allow-list of "*" only, when another site calls, then it is still refused: a wildcard names no origin', async () => {
    h.platform.cors = { origin: '*' };
    h.configCache.setCacheEntry('config/platform.json', h.platform);
    try {
      const res = await get(app.url, '/profiles', {
        ...AS_ADA,
        Origin: 'https://evil.example.com'
      });
      expect(res.status).toBe(403);
    } finally {
      delete h.platform.cors;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
    }
  });

  test('Given a request from iHub itself, from an origin the allow-list names, or without Origin, then it passes', async () => {
    h.platform.cors = { origin: ['https://intranet.example.com/'] };
    h.configCache.setCacheEntry('config/platform.json', h.platform);
    try {
      const sameOrigin = await get(app.url, '/profiles', { ...AS_ADA, Origin: app.url });
      const fetchMetadata = await get(app.url, '/profiles', {
        ...AS_ADA,
        Origin: app.url,
        'Sec-Fetch-Site': 'same-origin'
      });
      const listed = await get(app.url, '/profiles', {
        ...AS_ADA,
        Origin: 'https://intranet.example.com',
        'Sec-Fetch-Site': 'cross-site'
      });
      const none = await get(app.url, '/profiles', AS_ADA);
      expect([sameOrigin.status, fetchMetadata.status, listed.status, none.status]).toEqual([
        200, 200, 200, 200
      ]);
    } finally {
      delete h.platform.cors;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
    }
  });
});

describe('failures and aborts', () => {
  const SENTINEL = 'zq-sentinel-profile-4e2c';

  // The route itself never sees these: listScopes falls back on an iFinder
  // failure. A stub throws them, so this proves only the runner's mapping.
  test.each([
    ['an iFinder 500', { kind: 'http', status: 500 }, 502, 'UPSTREAM_ERROR'],
    ['an iFinder timeout', { kind: 'timeout' }, 504, 'TIMEOUT']
  ])(
    'Given the profile listing throws an IFinderError (%s), when the user reads a profile, then runIFinderRequest maps it through toServiceError and the detail names neither the profile nor the upstream text',
    async (_label, facts, status, code) => {
      const original = iFinderScopes.listScopes;
      iFinderScopes.listScopes = async () => {
        throw new IFinderError(`Reading ${SENTINEL} failed: ${SENTINEL}`, {
          ...facts,
          operation: 'profiles'
        });
      };
      try {
        const res = await get(app.url, `/profiles/${SENTINEL}`, AS_ADA);
        expect(res.status).toBe(status);
        expect(res.headers.get('content-type')).toContain(PROBLEM);
        expect(res.body.code).toBe(code);
        expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
      } finally {
        iFinderScopes.listScopes = original;
      }
    }
  );

  /** Send a request and close the connection once `kind` reached the stand-in. */
  async function abandon(pathBelowMount, kind) {
    const req = http.get(`${app.url}${MOUNT}${pathBelowMount}`, { headers: AS_ADA });
    req.on('error', () => {});
    await standIn.arrived(kind);
    req.destroy();
  }

  async function settled() {
    for (let n = 0; n < 200 && labelsOf('ihub.ifinder.browser.requests').length === 0; n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }

  test('Given the field catalog read in flight, when the client closes the connection, then the upstream call is aborted, the outcome is aborted, and nothing is logged as an error', async () => {
    standIn.state.hold.add('fields');
    await abandon('/profiles/contracts', 'fields');
    await expect(standIn.hangUp('fields')).resolves.toBe('fields');
    await settled();
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'aborted' }
    ]);
    expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    expect(aboutRequests()).toEqual([]);
  });

  test('Given the profile list read in flight, when the client closes the connection, then the outcome is aborted and nothing is logged as an error (the shared read itself runs on for other callers, S1b K7)', async () => {
    standIn.state.hold.add('configuration');
    await abandon('/profiles', 'configuration');
    await settled();
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'aborted' }
    ]);
    expect(aboutRequests()).toEqual([]);
  });
});

describe('a profile with an empty facet block', () => {
  test('Given a facetConfig with no facets at all, when the user reads it, then the profile has no facets and the source stays ifinder', async () => {
    standIn.state.configuration = configurationOf([
      source('contracts', 'Verträge (SharePoint)', { isDefault: true, facets: facetConfig() })
    ]);
    const res = await get(app.url, '/profiles/contracts', AS_ADA);
    expect(res.body).toMatchObject({ source: 'ifinder', facets: [] });
    expect(res.body).not.toHaveProperty('fallbackReason');
  });
});
