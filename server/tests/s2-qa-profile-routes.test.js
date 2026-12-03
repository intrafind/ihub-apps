// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of slice S2 (plan 5.2 S2, backend.md 1.4 E1/E2): the edges of
 * the two profile routes that `ifinderBrowserRoutes.profiles.test.js` does not
 * reach.
 *
 * - the gate runs before the limiter, and a refused request spends no budget;
 * - the Origin check (plan 8.1, CSRF row) on sibling, null, look-alike and
 *   environment-configured origins;
 * - profile ids at their edges: encoded slashes, NUL, 200 characters, Base64
 *   characters, Unicode, an id iFinder lists but the allow-list does not;
 * - the ETag: stable, language- and user-dependent, weak and list forms, and
 *   never a 304 in place of a refusal;
 * - labels for odd `lang` values and a `translations` block of the wrong shape;
 * - tolerant parsing as the route sees it;
 * - the field catalog cache and the one configuration read both routes share;
 * - which profile E1 names as the default.
 *
 * Each test signs in a user of its own (`freshUser`), because the routes keep
 * one limiter for the whole module and every test spends from it.
 *
 * Tests whose name starts with `DEFECT:` describe the behaviour the
 * specification asks for and fail against the code they were written for.
 */
const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const {
  startBrowserStandIn,
  startBrowserApp,
  get,
  configurationOf,
  source,
  facetConfig,
  fullFieldCatalog,
  b64,
  CONTRACTS_FACETS
} = await import('./helpers/ifinderBrowserApp.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog, FALLBACK_FACET_IDS } =
  await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

const PROBLEM = 'application/problem+json';
const users = {};
const standIn = await startBrowserStandIn();
const app = await startBrowserApp({ router, errorHandler, users });

let counter = 0;
/** A signed-in user no other test has spent budget for; returns the request headers. */
function freshUser(groups = ['authenticated']) {
  counter += 1;
  const id = `user-qa-${counter}`;
  users[id] = { id, name: `QA ${counter}`, email: `qa${counter}@example.com`, groups };
  return { 'x-test-user': id };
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
const outcomes = () =>
  labelsOf('ihub.ifinder.browser.requests').map(
    labels => `${labels['ihub.ifinder.operation']}:${labels['ihub.ifinder.outcome']}`
  );

/** Point the installation at the stand-in; `iFinder` adds to its settings. */
function configure(iFinder = {}) {
  h.setPlatform({
    iFinder: { baseUrl: standIn.url, defaultSearchProfile: 'contracts', timeout: 5000, ...iFinder }
  });
}

/** Set `platform.cors` for the duration of `fn`. */
async function withCors(cors, fn) {
  h.platform.cors = cors;
  h.configCache.setCacheEntry('config/platform.json', h.platform);
  try {
    return await fn();
  } finally {
    delete h.platform.cors;
    h.configCache.setCacheEntry('config/platform.json', h.platform);
  }
}

/** Spend a user's whole budget with requests that never reach iFinder (a 400). */
async function spendBudget(headers) {
  for (let n = 0; n < 120; n += 1) {
    const res = await get(app.url, '/profiles/%01', headers);
    expect(res.status).toBe(400);
  }
  expect((await get(app.url, '/profiles', headers)).status).toBe(429);
}

afterAll(async () => {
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
});

describe('the gate runs before the limiter', () => {
  test('Given a user who spent the whole budget, when iFinder is no longer configured, then the answer is 404 INTEGRATION_NOT_CONFIGURED, not 429', async () => {
    const asUser = freshUser();
    await spendBudget(asUser);
    configure({ baseUrl: '' });
    const res = await get(app.url, '/profiles', asUser);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('INTEGRATION_NOT_CONFIGURED');
  });

  test('Given a user who spent the whole budget, when the request comes from an origin that is not allowed, then the answer is 403 FORBIDDEN, not 429', async () => {
    const asUser = freshUser();
    await spendBudget(asUser);
    const res = await get(app.url, '/profiles/contracts', {
      ...asUser,
      Origin: 'https://evil.example.com'
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  test('Given a user who spent the whole budget, when their groups no longer grant iFinder, then the answer is 403 INTEGRATION_NOT_GRANTED, not 429', async () => {
    const asUser = freshUser();
    await spendBudget(asUser);
    users[asUser['x-test-user']].groups = ['noifinder'];
    const res = await get(app.url, '/profiles', asUser);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_NOT_GRANTED');
  });

  test('Given 125 requests of one user refused for their origin, when the user then asks from iHub itself, then the answer is 200: a refused request spends no budget', async () => {
    const asUser = freshUser();
    for (let n = 0; n < 125; n += 1) {
      const res = await get(app.url, '/profiles', {
        ...asUser,
        Origin: 'https://evil.example.com'
      });
      expect(res.status).toBe(403);
    }
    const res = await get(app.url, '/profiles', asUser);
    expect(res.status).toBe(200);
    expect(res.headers.get('ratelimit-remaining')).toBe('119');
  });

  test('Given 125 requests of a user whose groups do not grant iFinder, when the grant is given, then the next request is 200 with the whole budget left', async () => {
    const asUser = freshUser(['noifinder']);
    for (let n = 0; n < 125; n += 1) {
      expect((await get(app.url, '/profiles/contracts', asUser)).status).toBe(403);
    }
    users[asUser['x-test-user']].groups = ['authenticated'];
    const res = await get(app.url, '/profiles/contracts', asUser);
    expect(res.status).toBe(200);
    expect(res.headers.get('ratelimit-remaining')).toBe('119');
    expect(standIn.count('configuration')).toBe(1);
  });

  test.each([
    ['anonymous', () => ({}), '/profiles/contracts', 401, 'AUTH_REQUIRED'],
    ['not granted', () => freshUser(['noifinder']), '/profiles', 403, 'INTEGRATION_NOT_GRANTED'],
    [
      'refused origin',
      () => ({ ...freshUser(), Origin: 'https://evil.example.com' }),
      '/profiles',
      403,
      'FORBIDDEN'
    ],
    ['invalid id', () => freshUser(), '/profiles/%7F', 400, 'VALIDATION_FAILED'],
    [
      'profile not listed',
      () => freshUser(),
      '/profiles/not-mine',
      403,
      'INTEGRATION_SCOPE_NOT_ALLOWED'
    ]
  ])(
    'Given a request refused as %s, then the answer is problem+json with type, title, status, detail and code consistent with the HTTP status',
    async (_label, headers, pathBelowMount, status, code) => {
      const res = await get(app.url, pathBelowMount, headers());
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(res.body).toMatchObject({ type: `urn:ihub:problem:${code}`, status, code });
      expect(typeof res.body.title).toBe('string');
      expect(typeof res.body.detail).toBe('string');
      expect(res.body.detail.length).toBeGreaterThan(0);
      expect(res.body).not.toHaveProperty('error');
      expect(res.body).not.toHaveProperty('success');
    }
  );

  test('Given iFinder is not configured, when a user reads a profile, then the problem is complete as well', async () => {
    configure({ baseUrl: '' });
    const res = await get(app.url, '/profiles/contracts', freshUser());
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      type: 'urn:ihub:problem:INTEGRATION_NOT_CONFIGURED',
      status: 404,
      code: 'INTEGRATION_NOT_CONFIGURED'
    });
  });

  test('Given an anonymous caller, when it reads a profile, then the 401 carries no rate limit headers and iFinder is not asked', async () => {
    const res = await get(app.url, '/profiles/contracts');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.headers.get('ratelimit-limit')).toBeNull();
    expect(res.headers.get('retry-after')).toBeNull();
    expect(standIn.state.requests).toEqual([]);
    expect(outcomes()).toEqual([]);
  });

  test('Given an iFinder installation switched off that keeps its base URL, when a user lists the profiles, then the answer is 404 and iFinder is not asked', async () => {
    configure({ enabled: false });
    const res = await get(app.url, '/profiles', freshUser());
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.body.code).toBe('INTEGRATION_NOT_CONFIGURED');
    expect(standIn.state.requests).toEqual([]);
    expect(outcomes()).toEqual(['profiles:not_configured']);
  });

  test('Given 120 profile reads of one user, when the 121st and 122nd come, then each is 429 problem+json with an integer Retry-After within the window, and each counts rate_limited once under profile_config', async () => {
    const asUser = freshUser();
    for (let n = 0; n < 120; n += 1) {
      expect((await get(app.url, '/profiles/%01', asUser)).status).toBe(400);
    }
    recorded = fakeMeter();
    const first = await get(app.url, '/profiles/contracts', asUser);
    const second = await get(app.url, '/profiles/contracts', asUser);
    for (const refused of [first, second]) {
      expect(refused.status).toBe(429);
      expect(refused.headers.get('content-type')).toContain(PROBLEM);
      expect(refused.body).toMatchObject({
        type: 'urn:ihub:problem:RATE_LIMITED',
        status: 429,
        code: 'RATE_LIMITED'
      });
      const retryAfter = refused.headers.get('retry-after');
      expect(retryAfter).toMatch(/^\d+$/);
      expect(Number(retryAfter)).toBeGreaterThan(0);
      expect(Number(retryAfter)).toBeLessThanOrEqual(60);
    }
    expect(outcomes()).toEqual(['profile_config:rate_limited', 'profile_config:rate_limited']);
    expect(standIn.state.requests).toEqual([]);
  });
});

describe('the Origin check (plan 8.1, CSRF row)', () => {
  test('Given a sibling origin of the same site (Sec-Fetch-Site: same-site) that the allow-list does not name, when it reads a profile, then it is refused with 403 FORBIDDEN and the security event is counted once', async () => {
    const res = await get(app.url, '/profiles/contracts', {
      ...freshUser(),
      Origin: 'https://wiki.intranet.example.com',
      'Sec-Fetch-Site': 'same-site'
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(outcomes()).toEqual(['profile_config:forbidden']);
    expect(labelsOf('ihub.security.events')).toEqual([
      { 'security.event': 'cross_origin_refused' }
    ]);
    expect(standIn.state.requests).toEqual([]);
  });

  test.each([
    ['the opaque origin "null" (a sandboxed frame, a file)', 'null'],
    ['the listed host on another port', 'https://intranet.example.com:8443'],
    ['the listed host over plain http', 'http://intranet.example.com'],
    ['a host that only ends like the listed one', 'https://evilintranet.example.com'],
    ['a host that only starts like the listed one', 'https://intranet.example.com.evil.net']
  ])('Given %s, when it lists the profiles, then it is refused', async (_label, origin) => {
    await withCors({ origin: ['https://intranet.example.com'] }, async () => {
      const res = await get(app.url, '/profiles', {
        ...freshUser(),
        Origin: origin,
        'Sec-Fetch-Site': 'cross-site'
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });
  });

  test('Given an allow-list taken from an environment variable, when a listed origin calls, then it passes; an unlisted one is refused', async () => {
    process.env.QA_S2_CORS_ORIGINS = 'https://a.example.com, https://b.example.com';
    try {
      await withCors({ origin: ['${QA_S2_CORS_ORIGINS}'] }, async () => {
        const asUser = freshUser();
        const listed = await get(app.url, '/profiles', {
          ...asUser,
          Origin: 'https://b.example.com'
        });
        const unlisted = await get(app.url, '/profiles', {
          ...asUser,
          Origin: 'https://c.example.com'
        });
        expect([listed.status, unlisted.status]).toEqual([200, 403]);
      });
    } finally {
      delete process.env.QA_S2_CORS_ORIGINS;
    }
  });

  test('Given an allow-list of "*" next to an explicit host, when the explicit host calls, then it passes; any other origin is refused', async () => {
    await withCors({ origin: ['*', 'https://intranet.example.com/'] }, async () => {
      const asUser = freshUser();
      const listed = await get(app.url, '/profiles', {
        ...asUser,
        Origin: 'https://intranet.example.com'
      });
      const other = await get(app.url, '/profiles', { ...asUser, Origin: 'https://x.example' });
      expect([listed.status, other.status]).toEqual([200, 403]);
    });
  });
});

describe('profile ids at their edges', () => {
  const withProfiles = (...ids) => {
    standIn.state.configuration = configurationOf(
      ids.map((id, n) =>
        source(id, `Name ${n}`, {
          isDefault: n === 0,
          facets: facetConfig({ standard: ['creators.keyword'] })
        })
      )
    );
    configure({ defaultSearchProfile: ids[0] });
  };

  test('Given a listed profile whose id holds a slash, when it is asked for with %2F, then it is answered with the decoded id', async () => {
    withProfiles('team/legal', 'contracts');
    const res = await get(app.url, `/profiles/${encodeURIComponent('team/legal')}`, freshUser());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 'team/legal', source: 'ifinder' });
  });

  test('Given a profile id holding %00, when it is asked for, then the answer is 400 at /profileId and iFinder is not asked at all', async () => {
    const res = await get(app.url, '/profiles/contracts%00', freshUser());
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors).toEqual([expect.objectContaining({ pointer: '/profileId' })]);
    expect(standIn.state.requests).toEqual([]);
  });

  test('Given a listed profile id of exactly 200 characters, when it is asked for, then it is answered (the limit is inclusive)', async () => {
    const id = 'p'.repeat(199) + 'ä';
    withProfiles(id);
    const res = await get(app.url, `/profiles/${encodeURIComponent(id)}`, freshUser());
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);
  });

  test('Given an unlisted profile id of exactly 200 characters, when it is asked for, then it passes validation and is refused by the scope check (403)', async () => {
    const res = await get(app.url, `/profiles/${'q'.repeat(200)}`, freshUser());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
  });

  test('Given a listed profile id holding the Base64 characters +, = and /, when it is asked for encoded, then it is answered', async () => {
    withProfiles('a+b=c/d', 'contracts');
    const res = await get(app.url, `/profiles/${encodeURIComponent('a+b=c/d')}`, freshUser());
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('a+b=c/d');
  });

  test('Given a listed profile id with a literal +, when it is asked for unencoded, then + stays + (no form decoding of the path)', async () => {
    withProfiles('a+b', 'contracts');
    const res = await get(app.url, '/profiles/a+b', freshUser());
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('a+b');
  });

  test('Given the Base64 wire value of a listed profile (C13), when a client sends it as the id, then it is not taken for the profile: 403 with details.available', async () => {
    const res = await get(
      app.url,
      `/profiles/${encodeURIComponent(b64('contracts'))}`,
      freshUser()
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(res.body.details).toEqual({ available: ['contracts', 'offers', 'intranet'] });
  });

  test('Given a listed profile with a Unicode id, when it is asked for percent-encoded, then it is answered', async () => {
    withProfiles('Verträge-Ü-日本', 'contracts');
    const res = await get(
      app.url,
      `/profiles/${encodeURIComponent('Verträge-Ü-日本')}`,
      freshUser()
    );
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('Verträge-Ü-日本');
  });

  test('Given a profile iFinder lists but the allow-list does not offer, when it is asked for, then 403 names only the offered ones and its facets are never fetched', async () => {
    configure({ allowedSearchProfiles: ['offers'] });
    const res = await get(app.url, '/profiles/intranet', freshUser());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(res.body.details.available).not.toContain('intranet');
    expect(standIn.count('fields')).toBe(0);
    expect(outcomes()).toEqual(['profile_config:scope_denied']);
  });

  test('Given a listed id padded with a space, when it is asked for, then it is not trimmed into the listed one: 403', async () => {
    const res = await get(app.url, '/profiles/%20contracts', freshUser());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
  });

  test('Given a profile that only the user defaultSource block names (iFinder does not list it), when it is asked for, then it is refused', async () => {
    standIn.state.configuration = configurationOf(
      [source('contracts', 'Verträge', { isDefault: true })],
      { defaultSource: b64('secret-board') }
    );
    const res = await get(app.url, '/profiles/secret-board', freshUser());
    expect(res.status).toBe(403);
    expect(res.body.details).toEqual({ available: ['contracts'] });
  });
});

describe('the ETag of a profile configuration', () => {
  test('Given the same user and language, when the configuration is read twice with a fresh read of iFinder in between, then the ETag is the same', async () => {
    const asUser = freshUser();
    const first = await get(app.url, '/profiles/contracts?lang=de', asUser);
    iFinderSearchProfiles.reset();
    resetFieldCatalog();
    const second = await get(app.url, '/profiles/contracts?lang=de', asUser);
    expect(standIn.count('configuration')).toBe(2);
    expect(second.headers.get('etag')).toBe(first.headers.get('etag'));
  });

  test('Given de, de-AT and DE, then they share one ETag (one body); en has another', async () => {
    const asUser = freshUser();
    const tags = [];
    for (const lang of ['de', 'de-AT', 'DE', 'en']) {
      const res = await get(app.url, `/profiles/contracts?lang=${lang}`, asUser);
      expect(res.status).toBe(200);
      tags.push(res.headers.get('etag'));
    }
    expect(new Set(tags.slice(0, 3)).size).toBe(1);
    expect(tags[3]).not.toBe(tags[0]);
  });

  test('Given two users whose iFinder names the same profile differently, when the second sends the first one ETag, then the second gets the full answer, not 304', async () => {
    const asFirst = freshUser();
    const asSecond = freshUser();
    const first = await get(app.url, '/profiles/contracts?lang=en', asFirst);
    standIn.state.configuration = configurationOf([
      source('contracts', 'Contracts (second user)', {
        isDefault: true,
        facets: facetConfig(CONTRACTS_FACETS)
      })
    ]);
    const second = await get(app.url, '/profiles/contracts?lang=en', {
      ...asSecond,
      'If-None-Match': first.headers.get('etag')
    });
    expect(second.status).toBe(200);
    expect(second.body.name).toBe('Contracts (second user)');
    expect(second.headers.get('etag')).not.toBe(first.headers.get('etag'));
  });

  test.each([
    ['a weak form of the ETag', etag => `W/${etag}`],
    ['a list that holds the ETag', etag => `"other", ${etag} , "third"`],
    ['the wildcard', () => '*']
  ])(
    'Given If-None-Match with %s, then the answer is 304 without a body, with the ETag and Cache-Control private',
    async (_label, header) => {
      const asUser = freshUser();
      const first = await get(app.url, '/profiles/contracts?lang=en', asUser);
      const etag = first.headers.get('etag');
      const res = await get(app.url, '/profiles/contracts?lang=en', {
        ...asUser,
        'If-None-Match': header(etag)
      });
      expect(res.status).toBe(304);
      expect(res.body).toBeNull();
      expect(res.headers.get('etag')).toBe(etag);
      expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    }
  );

  test('Given an ETag that names another body, when it is sent, then the answer is 200', async () => {
    const res = await get(app.url, '/profiles/contracts?lang=en', {
      ...freshUser(),
      'If-None-Match': '"deadbeef-r2", W/"cafebabe-r2"'
    });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('contracts');
  });

  test('Given a user who holds the ETag of a profile that is no longer in their list, when they send it, then the answer is 403, never 304', async () => {
    const asUser = freshUser();
    const first = await get(app.url, '/profiles/offers?lang=en', asUser);
    expect(first.status).toBe(200);
    standIn.state.configuration = configurationOf([
      source('contracts', 'Verträge', { isDefault: true })
    ]);
    iFinderSearchProfiles.reset();
    const res = await get(app.url, '/profiles/offers?lang=en', {
      ...asUser,
      'If-None-Match': first.headers.get('etag')
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
  });

  test('Given a refusal, then it carries no Cache-Control that lets a browser keep it', async () => {
    const res = await get(app.url, '/profiles/not-mine', freshUser());
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control') || '').not.toMatch(/max-age=[1-9]/);
  });
});

describe('labels for odd languages and translations', () => {
  const asOne = async (query, configuration) => {
    if (configuration) standIn.state.configuration = configuration;
    const res = await get(app.url, `/profiles/contracts${query}`, freshUser());
    expect(res.status).toBe(200);
    return res.body;
  };
  const labelOf = (body, id) => body.facets.find(facet => facet.id === id)?.label;

  test.each([
    ['markup', '?lang=%3Cscript%3E'],
    ['a path', '?lang=..%2F..%2Fetc'],
    ['two values', '?lang=de&lang=fr'],
    ['an empty value', '?lang='],
    ['twelve characters', '?lang=de-ATXXXXXXX']
  ])(
    'Given a lang of %s, then the labels are in the platform default language (en)',
    async (_label, query) => {
      const body = await asOne(query);
      expect(labelOf(body, 'sourceName.keyword')).toBe('Source');
      expect(body.sortOptions[0]).toEqual({ id: 'relevance', label: 'Relevance' });
    }
  );

  test('Given a language iHub ships no texts for (fr), then the labels fall back to English, then the field id', async () => {
    const body = await asOne(
      '?lang=fr',
      configurationOf([
        source('contracts', 'Verträge', {
          isDefault: true,
          facets: facetConfig({ standard: ['creators.keyword', 'cust.region'] })
        })
      ])
    );
    expect(body.facets.map(facet => facet.label)).toEqual(['Author', 'cust.region']);
  });

  test('Given an administrator translation for de and lang de-AT, then the translation is used', async () => {
    const body = await asOne(
      '?lang=de-AT',
      configurationOf(
        [
          source('contracts', 'Verträge', {
            isDefault: true,
            facets: facetConfig({ standard: ['creators.keyword'] })
          })
        ],
        { translations: { 'ifs.filter.creators': { label_de_DE: 'Verfasser', label_en_EN: 'X' } } }
      )
    );
    expect(labelOf(body, 'creators.keyword')).toBe('Verfasser');
  });

  test.each([
    ['a list', ['ifs.filter.creators']],
    ['a string', 'ifs.filter.creators=Verfasser'],
    ['entries that are not objects', { 'ifs.filter.creators': 'Verfasser' }],
    ['labels that are not strings', { 'ifs.filter.creators': { label_de_DE: 42 } }],
    ['blank labels', { 'ifs.filter.creators': { label_de_DE: '   ' } }]
  ])(
    'Given a translations block of the wrong shape (%s), then the iHub labels are used and the answer is not an error',
    async (_label, translations) => {
      const configuration = configurationOf([
        source('contracts', 'Verträge', {
          isDefault: true,
          facets: facetConfig({ standard: ['creators.keyword'] })
        })
      ]);
      configuration.results.unshift({ translations });
      const body = await asOne('?lang=de', configuration);
      expect(body.source).toBe('ifinder');
      expect(labelOf(body, 'creators.keyword')).toBe('Autor');
    }
  );

  test('Given a label with markup and a very long label from iFinder, then both come back as JSON strings, unchanged', async () => {
    const long = 'L'.repeat(5000);
    const body = await asOne(
      '?lang=en',
      configurationOf(
        [
          source('contracts', 'Verträge', {
            isDefault: true,
            facets: facetConfig({ standard: ['creators.keyword', 'application.keyword'] })
          })
        ],
        {
          translations: {
            'ifs.filter.creators': { label_en_EN: '<img src=x onerror=alert(1)>' },
            'ifs.filter.application': { label_en_EN: long }
          }
        }
      )
    );
    expect(labelOf(body, 'creators.keyword')).toBe('<img src=x onerror=alert(1)>');
    expect(labelOf(body, 'application.keyword')).toBe(long);
  });
});

describe('tolerant parsing, as the route answers it', () => {
  const read = async (sources, id = 'contracts') => {
    standIn.state.configuration = configurationOf(sources);
    configure({ defaultSearchProfile: id });
    const res = await get(app.url, `/profiles/${encodeURIComponent(id)}?lang=en`, freshUser());
    return res;
  };

  test('Given the same profile listed twice, then the first entry wins: its name and its facets', async () => {
    const res = await read([
      source('contracts', 'First', {
        isDefault: true,
        facets: facetConfig({ standard: ['creators.keyword'] })
      }),
      source('contracts', 'Second', { facets: facetConfig({ standard: ['languages.keyword'] }) })
    ]);
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('First');
    expect(res.body.facets.map(facet => facet.id)).toEqual(['creators.keyword']);
  });

  test('Given a source whose name is not a string, then the profile is named by its id', async () => {
    const odd = source('contracts', 'x', { isDefault: true, facets: facetConfig() });
    odd.name = { de: 'Verträge' };
    const res = await read([odd]);
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('contracts');
  });

  test('Given a _facet.* name next to good names, then the whole profile falls back with legacy_facets', async () => {
    const res = await read([
      source('contracts', 'Verträge', {
        isDefault: true,
        facets: facetConfig({ standard: ['creators.keyword', '_facet.application'] })
      })
    ]);
    expect(res.body).toMatchObject({ source: 'fallback', fallbackReason: 'legacy_facets' });
    expect(recorded['ihub.ifinder.profile_config.fallbacks']).toEqual([
      [1, { 'ihub.ifinder.fallback_reason': 'legacy_facets' }]
    ]);
  });

  test('Given a name that is only in expanded, then it is no facet', async () => {
    const res = await read([
      source('contracts', 'Verträge', {
        isDefault: true,
        facets: facetConfig({
          standard: ['creators.keyword'],
          expanded: ['creators.keyword', 'languages.keyword']
        })
      })
    ]);
    expect(res.body.facets).toEqual([
      { id: 'creators.keyword', label: 'Author', kind: 'terms', expanded: true }
    ]);
  });

  test('Given a field in both hierarchical and dateFilter, then it is a tree, once', async () => {
    const res = await read([
      source('contracts', 'Verträge', {
        isDefault: true,
        facets: facetConfig({ hierarchical: ['navigationTree'], dateFilter: ['navigationTree'] })
      })
    ]);
    expect(res.body.facets).toEqual([
      { id: 'navigationTree', label: 'Folder', kind: 'tree', expanded: false }
    ]);
  });

  test('Given twelve facets with the date facet last, then ten come back and the cut drops the date', async () => {
    const standard = Array.from({ length: 11 }, (_, n) => `cust.f${n}`);
    const res = await read([
      source('contracts', 'Verträge', {
        isDefault: true,
        facets: facetConfig({ standard, dateFilter: ['modificationDate'] })
      })
    ]);
    expect(res.body.facets).toHaveLength(10);
    expect(res.body.facets.some(facet => facet.kind === 'date')).toBe(false);
  });

  test('Given facet entries that are not { name } (numbers, null, nested lists), then they are skipped and the readable names are kept', async () => {
    const facets = facetConfig({ standard: ['creators.keyword'] });
    facets.standard.push(42, null, [{ name: 'x' }], { name: 7 });
    const res = await read([source('contracts', 'Verträge', { isDefault: true, facets })]);
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('ifinder');
    expect(res.body.facets.map(facet => facet.id)).toEqual(['creators.keyword']);
  });

  test('Given a sources block that is not a list, then E1 falls back to the configured default and E2 to the fallback facets', async () => {
    standIn.state.configuration = { results: [{ sources: { value: b64('contracts') } }] };
    const asUser = freshUser();
    const listed = await get(app.url, '/profiles', asUser);
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ source: 'configured-default', hint: 'unavailable' });
    const one = await get(app.url, '/profiles/contracts', asUser);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ source: 'fallback', fallbackReason: 'unavailable' });
  });
});

describe('the field catalog and the one configuration read', () => {
  test('Given two users and two profiles, when each reads a profile, then the field catalog is read once per base URL, and again for another base URL', async () => {
    await get(app.url, '/profiles/contracts', freshUser());
    await get(app.url, '/profiles/offers', freshUser());
    expect(standIn.count('fields')).toBe(1);
    configure({ baseUrl: `${standIn.url}/` });
    await get(app.url, '/profiles/contracts', freshUser());
    expect(standIn.count('fields')).toBe(2);
  });

  test('Given the field catalog fails (500), when a fallback profile is read, then all six fallback facets and three sort orders come back, and the next read asks again', async () => {
    standIn.state.fields = 500;
    standIn.state.errorBody = { message: 'catalog exploded' };
    const asUser = freshUser();
    const res = await get(app.url, '/profiles/offers?lang=en', asUser);
    expect(res.status).toBe(200);
    expect(res.body.facets.map(facet => facet.id)).toEqual([...FALLBACK_FACET_IDS]);
    expect(res.body.sortOptions.map(option => option.id)).toEqual([
      'relevance',
      '-modificationDate',
      'modificationDate'
    ]);
    expect(JSON.stringify(res.body)).not.toContain('exploded');
    await get(app.url, '/profiles/offers?lang=en', asUser);
    expect(standIn.count('fields')).toBe(2);
  });

  test('Given a field catalog without modificationDate, when a fallback profile is read, then only relevance is offered and the date facet is left out', async () => {
    const catalog = fullFieldCatalog();
    delete catalog.modificationDate;
    standIn.state.fields = catalog;
    const res = await get(app.url, '/profiles/offers?lang=en', freshUser());
    expect(res.body.sortOptions).toEqual([{ id: 'relevance', label: 'Relevance' }]);
    expect(res.body.facets.map(facet => facet.id)).toEqual(
      FALLBACK_FACET_IDS.filter(id => id !== 'modificationDate')
    );
  });

  test('Given a field catalog in which modificationDate aggregates but does not sort, then the date facet stays and the date sort orders go', async () => {
    const catalog = fullFieldCatalog();
    catalog.modificationDate.sort = null;
    standIn.state.fields = catalog;
    const res = await get(app.url, '/profiles/offers?lang=en', freshUser());
    expect(res.body.facets.map(facet => facet.id)).toContain('modificationDate');
    expect(res.body.sortOptions.map(option => option.id)).toEqual(['relevance']);
  });

  test('Given a user who lists the profiles and reads two of them, then iFinder is asked for the configuration once and for the field catalog once', async () => {
    const asUser = freshUser();
    expect((await get(app.url, '/profiles', asUser)).status).toBe(200);
    expect((await get(app.url, '/profiles/contracts', asUser)).status).toBe(200);
    expect((await get(app.url, '/profiles/offers', asUser)).status).toBe(200);
    expect(standIn.count('configuration')).toBe(1);
    expect(standIn.count('fields')).toBe(1);
  });

  test('Given iFinder refuses the configuration (403), when the user lists and reads profiles within a minute, then iFinder is asked once (C12) and every answer says forbidden', async () => {
    standIn.state.configuration = 403;
    const asUser = freshUser();
    const listed = await get(app.url, '/profiles', asUser);
    const first = await get(app.url, '/profiles/contracts', asUser);
    const second = await get(app.url, '/profiles/contracts', asUser);
    expect(listed.body.hint).toBe('forbidden');
    expect([first.body.fallbackReason, second.body.fallbackReason]).toEqual([
      'forbidden',
      'forbidden'
    ]);
    expect(standIn.count('configuration')).toBe(1);
  });
});

describe('which profile E1 names as the default', () => {
  const PROFILES = () => [
    source('offers', 'Angebote'),
    source('contracts', 'Verträge', { isDefault: true }),
    source('intranet', 'Intranet')
  ];
  const defaults = body => body.items.filter(item => item.isDefault).map(item => item.id);

  test('Given a pinned profile iFinder lists, then it is the only item, the default, and fixed, whatever the user chose', async () => {
    configure({ allowUserSearchProfileChange: false, defaultSearchProfile: 'intranet' });
    standIn.state.configuration = configurationOf(PROFILES(), { defaultSource: b64('offers') });
    const res = await get(app.url, '/profiles', freshUser());
    expect(res.body).toMatchObject({
      items: [{ id: 'intranet', name: 'Intranet', isDefault: true }],
      defaultProfile: 'intranet',
      fixed: true,
      source: 'ifinder'
    });
  });

  test('Given an installation default iFinder lists, then it wins over the user defaultSource', async () => {
    configure({ defaultSearchProfile: 'intranet' });
    standIn.state.configuration = configurationOf(PROFILES(), { defaultSource: b64('offers') });
    const res = await get(app.url, '/profiles', freshUser());
    expect(res.body.defaultProfile).toBe('intranet');
    expect(defaults(res.body)).toEqual(['intranet']);
  });

  test('Given a defaultSource that is no Base64 id, then it is ignored and the source marked isDefault is the default', async () => {
    configure({ defaultSearchProfile: 'not-listed' });
    standIn.state.configuration = configurationOf(PROFILES(), { defaultSource: '***' });
    const res = await get(app.url, '/profiles', freshUser());
    expect(res.body.defaultProfile).toBe('contracts');
    expect(defaults(res.body)).toEqual(['contracts']);
  });

  test('Given a defaultSource that names a listed profile, then exactly one item is isDefault', async () => {
    configure({ defaultSearchProfile: 'not-listed' });
    standIn.state.configuration = configurationOf(PROFILES(), {
      defaultSource: b64('intranet')
    });
    const res = await get(app.url, '/profiles', freshUser());
    expect(defaults(res.body)).toEqual(['intranet']);
  });

  test('DEFECT: Given a defaultSource that names a profile the allow-list does not offer, when the user lists the profiles, then the offered source marked isDefault is the default, not the first one', async () => {
    configure({
      defaultSearchProfile: 'not-listed',
      allowedSearchProfiles: ['offers', 'contracts']
    });
    standIn.state.configuration = configurationOf(PROFILES(), {
      defaultSource: b64('intranet')
    });
    const res = await get(app.url, '/profiles', freshUser());
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.id)).toEqual(['offers', 'contracts']);
    // The order agreed for S2: ... then the user's defaultSource, then the
    // source marked isDefault, then the first. The user's choice is not
    // offered, so the next rule (isDefault: contracts) applies.
    expect(res.body.defaultProfile).toBe('contracts');
    expect(defaults(res.body)).toEqual(['contracts']);
  });

  test('DEFECT: Given a pinned profile that iFinder does not list for the user, when the user lists the profiles, then it is not presented as a profile of the user own iFinder list', async () => {
    configure({ allowUserSearchProfileChange: false, defaultSearchProfile: 'contracts' });
    standIn.state.configuration = configurationOf(
      [source('offers', 'Angebote', { isDefault: true }), source('intranet', 'Intranet')],
      { defaultSource: b64('intranet') }
    );
    const res = await get(app.url, '/profiles', freshUser());
    expect(res.status).toBe(200);
    // `source: "ifinder"` says the list is the user's own (iFinderScopes
    // `verified`); a pinned profile iFinder did not list is the configured one.
    const unlistedAsOwn =
      res.body.source === 'ifinder' && res.body.items.some(item => item.id === 'contracts');
    expect(unlistedAsOwn).toBe(false);
  });
});
