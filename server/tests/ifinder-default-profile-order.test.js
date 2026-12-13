// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which iFinder search profile iHub takes as a user's default: the order the
 * product owner decided on 2026-12-05 (`ifinder/defaultCandidates.js`), first
 * match wins:
 *
 *   1. the app's pin, or the installation's default when users may not change
 *      the profile (enforced);
 *   2. the user's own iFinder choice (`defaultSource`), when listed and offered;
 *   3. the app's default;
 *   4. the installation's `defaultSearchProfile`, when offered;
 *   5. iFinder's administrator default (`isDefault`, then `default`);
 *   6. the first offered profile.
 *
 * Covered here for the decision itself, the chat scope picker
 * (`iFinderScopes.listScopes`), the chat tools that name no profile
 * (`resolveToolSearchProfile`, `tools/iFinder.js`), and the service calls that
 * fall back without a profile (`iFinderService.defaultSearchProfileFor`). Those
 * read the user's list through the picker's cached loader
 * (`iFinderSearchProfiles.getUserSearchProfiles`): a cold cache costs one read,
 * shared by concurrent callers; a warm one none; a failed read falls back to the
 * installation's default and the search still runs.
 */
import { jest } from '@jest/globals';

const throttledFetchMock = jest.fn();

jest.unstable_mockModule('../requestThrottler.js', () => ({
  throttledFetch: throttledFetchMock
}));

const { parseSearchConfiguration, default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { default: iFinderTokenProvider } =
  await import('../services/integrations/iFinderTokenProvider.js');
const {
  default: iFinderScopes,
  resolveToolSearchProfile,
  cachedDefaultSearchProfile
} = await import('../services/integrations/scopes/iFinderScopes.js');
const { chooseDefaultProfile, defaultProfileFor } =
  await import('../services/integrations/ifinder/defaultCandidates.js');
const { TRANSIENT_FAILURE_TTL_MS } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { search: searchTool } = await import('../tools/iFinder.js');

const BASE_URL = 'https://ifinder.example';
const ADA = { id: 'user-ada', name: 'Ada', groups: ['authenticated'] };
const b64 = id => Buffer.from(id, 'utf8').toString('base64');

/** One `sources` entry as iFinder sends it. */
function source(id, { isDefault = false, legacyDefault = false } = {}) {
  return {
    value: b64(id),
    name: id,
    ...(isDefault ? { isDefault: true } : {}),
    ...(legacyDefault ? { default: true } : {})
  };
}

/**
 * The user's profile list as the parser returns it, from a `getconfiguration`
 * answer. `defaultSource` is the wire value (`undefined` leaves the block out).
 */
function profilesOf(sources, defaultSource) {
  const results = [{ sources }];
  if (defaultSource !== undefined) results.push({ defaultSource });
  return parseSearchConfiguration({ results }).profiles;
}

/** The four profiles most cases use: `contracts` is iFinder's administrator default. */
const SOURCES = () => [
  source('offers'),
  source('contracts', { isDefault: true }),
  source('intranet'),
  source('archive')
];

let cfg;

/** The installation's settings, as `getIFinderConfig()` shapes them. */
function configure(settings = {}) {
  cfg = {
    enabled: true,
    baseUrl: BASE_URL,
    defaultSearchProfile: 'intranet',
    searchProfileApplication: 'ifinder',
    allowedSearchProfiles: [],
    allowUserSearchProfileChange: true,
    timeout: 5000,
    endpoints: { search: '/profiles/{profileId}/_search' },
    ...settings
  };
}

/** An app bound to iFinder with these scope settings. */
const appWith = settings => ({ id: 'legal', integrations: { ifinder: settings } });

/** Put a user's profile list into the per-user cache, as a read of it would. */
function cacheProfiles(user, profiles) {
  iFinderSearchProfiles.cache.set(`${cfg.baseUrl}::${cfg.searchProfileApplication}::${user.id}`, {
    value: { profiles, facetConfigs: new Map(), translations: new Map() },
    expiresAt: Date.now() + 60000
  });
}

/** The profile ids of the search requests sent to iFinder. */
function searchedProfiles() {
  return throttledFetchMock.mock.calls
    .map(([, url]) => String(url))
    .filter(url => url.includes('/_search'))
    .map(url => decodeURIComponent(url.match(/\/profiles\/([^/]+)\/_search/)[1]));
}

/**
 * What the stand-in iFinder answers to `getconfiguration`: a payload, an HTTP
 * status, a promise the test settles itself, or a function of the request
 * options (a read that honours its `timeout`, a network failure).
 */
let configurationAnswer;

/** A `getconfiguration` payload around these sources. */
function configurationPayload(sources, defaultSource) {
  return { results: [{ sources }, { defaultSource }], systemData: { version: '6.9.0' } };
}

/**
 * A JSON response of the stand-in. The body is also a stream of one chunk:
 * the internal API reads it capped, chunk by chunk (`ifinder/internalApi.js`).
 */
function jsonResponse(status, body) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    body: [text],
    json: async () => body,
    text: async () => text
  };
}

/** The stand-in iFinder behind `throttledFetch`: the configuration action and the search. */
async function standInFetch(_label, url, options) {
  if (String(url).includes('action=getconfiguration')) {
    const answer =
      typeof configurationAnswer === 'function'
        ? await configurationAnswer(options)
        : await configurationAnswer;
    return typeof answer === 'number' ? jsonResponse(answer, {}) : jsonResponse(200, answer);
  }
  return jsonResponse(200, { results: [], metadata: { totalHits: 0 } });
}

/** How many requests asked iFinder for the user's configuration. */
function configurationReads() {
  return throttledFetchMock.mock.calls.filter(([, url]) =>
    String(url).includes('action=getconfiguration')
  ).length;
}

beforeEach(() => {
  throttledFetchMock.mockReset();
  throttledFetchMock.mockImplementation(standInFetch);
  // The user chose `offers` in iFinder.
  configurationAnswer = configurationPayload(SOURCES(), b64('offers'));
  iFinderSearchProfiles.reset();
  configure();
  iFinderService.getConfig = () => cfg;
  iFinderTokenProvider.getAuthorizationHeader = async () => 'Bearer test';
});

describe('the default profile order of 2026-12-05 (defaultProfileFor)', () => {
  test('Given an app that pins a profile, when the default is decided, then the pin wins over the app default, the user choice and the installation default', () => {
    const profiles = profilesOf(SOURCES(), b64('offers'));
    const app = appWith({ pinnedScope: 'archive', defaultScope: 'contracts' });
    expect(defaultProfileFor({ cfg, app, profiles })).toBe('archive');
  });

  test('Given users may not change the profile (allowUserSearchProfileChange false), when the user chose another profile in iFinder, then the installation default is enforced', () => {
    configure({ allowUserSearchProfileChange: false });
    const profiles = profilesOf(SOURCES(), b64('offers'));
    expect(defaultProfileFor({ cfg, app: null, profiles })).toBe('intranet');
  });

  test('Given an app default that is offered, when the user chose another profile in iFinder, then the user choice wins: only a pin enforces', () => {
    const profiles = profilesOf(SOURCES(), b64('offers'));
    expect(defaultProfileFor({ cfg, app: appWith({ defaultScope: 'archive' }), profiles })).toBe(
      'offers'
    );
  });

  test('Given an offered app default and no user choice, when the default is decided, then the app default wins over the installation default', () => {
    const profiles = profilesOf(SOURCES(), '');
    expect(defaultProfileFor({ cfg, app: appWith({ defaultScope: 'archive' }), profiles })).toBe(
      'archive'
    );
  });

  test("Given an app default and a user choice iHub's allow-list refuses, when the default is decided, then the user choice is skipped and the app default wins", () => {
    configure({ allowedSearchProfiles: ['archive', 'contracts'] });
    const profiles = profilesOf(SOURCES(), b64('offers'));
    expect(defaultProfileFor({ cfg, app: appWith({ defaultScope: 'archive' }), profiles })).toBe(
      'archive'
    );
  });

  test('Given an app default the user is not offered and no user choice, when the default is decided, then it is skipped and the installation default wins', () => {
    const profiles = profilesOf(SOURCES(), '');
    expect(defaultProfileFor({ cfg, app: appWith({ defaultScope: 'hr' }), profiles })).toBe(
      'intranet'
    );
  });

  test('Given the user chose a listed profile in iFinder and the installation default is listed too, when the default is decided, then the user choice wins', () => {
    const profiles = profilesOf(SOURCES(), b64('offers'));
    expect(defaultProfileFor({ cfg, app: null, profiles })).toBe('offers');
  });

  test("Given a user choice iHub's allow-list refuses, when the default is decided, then it is skipped and the installation default wins", () => {
    configure({ allowedSearchProfiles: ['contracts', 'archive'] });
    const profiles = profilesOf(SOURCES(), b64('offers'));
    expect(defaultProfileFor({ cfg, app: null, profiles })).toBe('intranet');
  });

  test.each([
    ['names a profile iFinder does not list', b64('hr')],
    ['is empty (the user chose none)', ''],
    ['is no Base64 id', '***'],
    ['is missing', undefined]
  ])(
    'Given a defaultSource that %s, when the default is decided, then it is skipped and the installation default wins',
    (_case, defaultSource) => {
      const profiles = profilesOf(SOURCES(), defaultSource);
      expect(defaultProfileFor({ cfg, app: null, profiles })).toBe('intranet');
    }
  );

  test('Given neither a user choice nor an offered installation default, when the default is decided, then the source iFinder marks isDefault wins', () => {
    configure({ defaultSearchProfile: 'not-listed' });
    const profiles = profilesOf(SOURCES(), '');
    expect(defaultProfileFor({ cfg, app: null, profiles })).toBe('contracts');
  });

  test('Given only a source marked with the legacy default, when the default is decided after the installation default, then it wins over the first', () => {
    configure({ defaultSearchProfile: 'not-listed' });
    const profiles = profilesOf([source('offers'), source('archive', { legacyDefault: true })], '');
    expect(defaultProfileFor({ cfg, app: null, profiles })).toBe('archive');
  });

  test('Given no step names an offered profile, when the default is decided, then the first offered profile wins', () => {
    configure({ defaultSearchProfile: 'not-listed', allowedSearchProfiles: ['archive', 'offers'] });
    const profiles = profilesOf(SOURCES(), b64('intranet'));
    expect(defaultProfileFor({ cfg, app: null, profiles })).toBe('offers');
  });

  test('Given the user list is unknown, when the default is decided, then the installation default wins, and an app default from the allow-list comes before it', () => {
    configure({ allowedSearchProfiles: ['archive'] });
    expect(defaultProfileFor({ cfg, app: null, profiles: null })).toBe('intranet');
    expect(
      defaultProfileFor({ cfg, app: appWith({ defaultScope: 'archive' }), profiles: null })
    ).toBe('archive');
  });

  test('Given ids only, when chooseDefaultProfile decides, then each step takes a profile only when it is offered', () => {
    expect(
      chooseDefaultProfile({
        offered: ['a', 'b', 'c'],
        userChoice: 'x',
        appDefault: 'y',
        configuredDefault: 'z',
        adminDefaults: ['q', 'c']
      })
    ).toBe('c');
    expect(chooseDefaultProfile({ offered: ['a'], enforced: 'p', userChoice: 'a' })).toBe('p');
    expect(chooseDefaultProfile({ offered: ['a', 'b'], userChoice: 'b', appDefault: 'a' })).toBe(
      'b'
    );
  });
});

describe('the chat scope picker (iFinderScopes.listScopes)', () => {
  test('Given the user chose a listed profile in iFinder, when the picker lists the scopes, then that profile is the default, not the installation default', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const listing = await iFinderScopes.listScopes({ user: ADA, app: null });
    expect(listing.defaultScope).toBe('offers');
    expect(listing.scopes.filter(scope => scope.isDefault).map(scope => scope.id)).toEqual([
      'offers'
    ]);
  });

  test('Given an app default, when the picker lists the scopes for that app, then the user choice wins over it', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const listing = await iFinderScopes.listScopes({
      user: ADA,
      app: appWith({ defaultScope: 'archive' })
    });
    expect(listing.defaultScope).toBe('offers');
    expect(listing.fixed).toBe(false);
  });

  test('Given an app default and a user who chose none, when the picker lists the scopes for that app, then the app default wins over the installation default', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), ''));
    const listing = await iFinderScopes.listScopes({
      user: ADA,
      app: appWith({ defaultScope: 'archive' })
    });
    expect(listing.defaultScope).toBe('archive');
  });

  test('Given an app pin, when the picker lists the scopes for that app, then the pin is the only, fixed scope whatever the user chose', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const listing = await iFinderScopes.listScopes({
      user: ADA,
      app: appWith({ pinnedScope: 'archive' })
    });
    expect(listing).toMatchObject({ defaultScope: 'archive', fixed: true });
  });

  test('Given users may not change the profile, when the picker lists the scopes, then the installation default is the only, fixed scope whatever the user chose', async () => {
    configure({ allowUserSearchProfileChange: false });
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const listing = await iFinderScopes.listScopes({ user: ADA, app: null });
    expect(listing).toMatchObject({ defaultScope: 'intranet', fixed: true });
    expect(listing.scopes.map(scope => scope.id)).toEqual(['intranet']);
  });
});

describe('the chat tools when no profile is named', () => {
  test('Given the user list is cached with a user choice, when a tool call names no profile and the chat no scope, then it searches the user choice without asking iFinder for the list', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const resolved = await resolveToolSearchProfile({ user: ADA, appConfig: null });
    expect(resolved).toEqual({ searchProfile: 'offers', fixed: false });
    expect(configurationReads()).toBe(0);
  });

  test('Given the user list is not cached, when a tool call names no profile, then it reads the list once and searches the user choice', async () => {
    const resolved = await resolveToolSearchProfile({ user: ADA, appConfig: null });
    expect(resolved).toEqual({ searchProfile: 'offers', fixed: false });
    expect(configurationReads()).toBe(1);
  });

  test('Given the user list cannot be read (iFinder answers 403), when a tool call names no profile, then it falls back to the installation default without throwing', async () => {
    configurationAnswer = 403;
    const resolved = await resolveToolSearchProfile({ user: ADA, appConfig: null });
    expect(resolved).toEqual({ searchProfile: 'intranet', fixed: false });
    expect(configurationReads()).toBe(1);
  });

  test('Given an app default and a cached user choice, when a tool call names no profile, then the user choice is searched', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const resolved = await resolveToolSearchProfile({
      user: ADA,
      appConfig: appWith({ defaultScope: 'archive' })
    });
    expect(resolved.searchProfile).toBe('offers');
  });

  test('Given an app default and a list that cannot be read, when a tool call names no profile, then the app default is searched when the allow-list offers it', async () => {
    configure({ allowedSearchProfiles: ['archive'] });
    configurationAnswer = 500;
    const resolved = await resolveToolSearchProfile({
      user: ADA,
      appConfig: appWith({ defaultScope: 'archive' })
    });
    expect(resolved.searchProfile).toBe('archive');
  });

  test('Given an anonymous caller, when the default is asked for, then it is the installation default and iFinder is not asked', async () => {
    expect(await cachedDefaultSearchProfile({ user: { id: 'anonymous' } })).toBe('intranet');
    expect(await cachedDefaultSearchProfile({})).toBe('intranet');
    expect(configurationReads()).toBe(0);
  });

  test('Given a cached user choice, when the iFinder_search tool runs without a profile, then iFinder is searched in the user choice', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    await searchTool({ query: 'report', user: ADA, chatId: 'chat-1', appConfig: null });
    expect(searchedProfiles()).toEqual(['offers']);
    expect(configurationReads()).toBe(0);
  });
});

describe('the service calls that fall back without a profile (iFinderService)', () => {
  test('Given a cached user choice, when a search names no profile, then it searches the user choice', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    await iFinderService.search({ query: 'report', user: ADA, chatId: 'project-1' });
    expect(searchedProfiles()).toEqual(['offers']);
    expect(configurationReads()).toBe(0);
  });

  test('Given a cold cache, when a search names no profile, then the list is read once and the search runs in the user choice', async () => {
    await iFinderService.search({ query: 'report', user: ADA, chatId: 'project-1' });
    expect(searchedProfiles()).toEqual(['offers']);
    expect(configurationReads()).toBe(1);
  });

  test('Given a cold cache, when a second search follows, then it reuses the cached list and makes no second read', async () => {
    await iFinderService.search({ query: 'report', user: ADA, chatId: 'project-1' });
    await iFinderService.search({ query: 'offer', user: ADA, chatId: 'project-1' });
    expect(searchedProfiles()).toEqual(['offers', 'offers']);
    expect(configurationReads()).toBe(1);
  });

  test('Given a cold cache, when several searches without a profile start at once, then they share one list read', async () => {
    let release;
    configurationAnswer = new Promise(resolve => {
      release = resolve;
    });
    const searches = [1, 2, 3].map(n =>
      iFinderService.search({ query: `q${n}`, user: ADA, chatId: 'workflow-1' })
    );
    await new Promise(resolve => setImmediate(resolve));
    release(configurationPayload(SOURCES(), b64('offers')));
    await Promise.all(searches);
    expect(configurationReads()).toBe(1);
    expect(searchedProfiles()).toEqual(['offers', 'offers', 'offers']);
  });

  test('Given an expired cached list, when the default is asked for, then the list is read again', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('archive')));
    const key = `${cfg.baseUrl}::${cfg.searchProfileApplication}::${ADA.id}`;
    iFinderSearchProfiles.cache.get(key).expiresAt = Date.now() - 1;
    expect(await iFinderService.defaultSearchProfileFor(ADA)).toBe('offers');
    expect(configurationReads()).toBe(1);
  });

  test.each([
    ['iFinder is down (500)', 500],
    ['the user lacks fi_ifinder_allow (403)', 403]
  ])(
    'Given %s, when a search names no profile, then it falls back to the installation default and the search still runs',
    async (_case, status) => {
      configurationAnswer = status;
      await iFinderService.search({ query: 'report', user: ADA, chatId: 'project-1' });
      expect(configurationReads()).toBe(1);
      expect(searchedProfiles()).toEqual(['intranet']);
    }
  );

  test('Given no iFinder token can be had for the list read, when the default is asked for, then it is the installation default and nothing is thrown', async () => {
    iFinderTokenProvider.getAuthorizationHeader = async () => {
      throw new Error('no iFinder JWT for this user');
    };
    await expect(iFinderService.defaultSearchProfileFor(ADA)).resolves.toBe('intranet');
    await expect(cachedDefaultSearchProfile({ user: ADA })).resolves.toBe('intranet');
  });

  test('Given an anonymous or missing user, when the service default is asked for, then it is the installation default without a read', async () => {
    expect(await iFinderService.defaultSearchProfileFor({ id: 'anonymous' })).toBe('intranet');
    expect(await iFinderService.defaultSearchProfileFor(undefined)).toBe('intranet');
    expect(configurationReads()).toBe(0);
  });

  test('Given users may not change the profile, when a search names no profile, then the installation default is searched whatever the user chose', async () => {
    configure({ allowUserSearchProfileChange: false });
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    await iFinderService.search({ query: 'report', user: ADA, chatId: 'project-1' });
    expect(searchedProfiles()).toEqual(['intranet']);
  });

  test('Given a user choice, and an app default for a user who chose none, when the profiles are listed for the model, then defaultSearchProfile follows the order and iFinder own mark stays isUserDefault', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const plain = await iFinderService.listProfiles({ user: ADA, chatId: 'chat-1' });
    expect(plain.defaultSearchProfile).toBe('offers');
    expect(plain.profiles.find(profile => profile.isDefault).id).toBe('offers');
    expect(plain.profiles.find(profile => profile.isUserDefault).id).toBe('offers');

    const withChoice = await iFinderService.listProfiles({
      user: ADA,
      chatId: 'chat-1',
      appConfig: appWith({ defaultScope: 'archive' })
    });
    expect(withChoice.defaultSearchProfile).toBe('offers');

    const BOB = { id: 'user-bob', name: 'Bob', groups: ['authenticated'] };
    cacheProfiles(BOB, profilesOf(SOURCES(), ''));
    const forApp = await iFinderService.listProfiles({
      user: BOB,
      chatId: 'chat-2',
      appConfig: appWith({ defaultScope: 'archive' })
    });
    expect(forApp.defaultSearchProfile).toBe('archive');
    expect(forApp.profiles.filter(profile => profile.isDefault).map(p => p.id)).toEqual([
      'archive'
    ]);
  });
});

describe('an app whose picker is hidden without a pin (fixed in the app editor before the profiles were loaded)', () => {
  const HIDDEN = appWith({ scopePicker: 'hidden' });

  test('Given a hidden picker and no pin, when the default is decided, then it is the installation default, not the user choice', () => {
    const profiles = profilesOf(SOURCES(), b64('offers'));
    expect(defaultProfileFor({ cfg, app: HIDDEN, profiles })).toBe('intranet');
  });

  test('Given a hidden picker with a start profile but no pin, when the default is decided, then it is the start profile', () => {
    const profiles = profilesOf(SOURCES(), b64('offers'));
    const app = appWith({ scopePicker: 'hidden', defaultScope: 'archive' });
    expect(defaultProfileFor({ cfg, app, profiles })).toBe('archive');
  });

  test('Given a hidden picker and no pin, when a tool call names no profile, then the installation default is searched without reading the list', async () => {
    const resolved = await resolveToolSearchProfile({ user: ADA, appConfig: HIDDEN });
    expect(resolved).toEqual({ searchProfile: 'intranet', fixed: false });
    expect(configurationReads()).toBe(0);
  });

  test('Given a hidden picker and no pin, when the scopes are listed, then the default is the installation default and the model may still name another profile (not fixed)', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const listing = await iFinderScopes.listScopes({ user: ADA, app: HIDDEN });
    expect(listing).toMatchObject({ defaultScope: 'intranet', fixed: false });
    const picked = await resolveToolSearchProfile({
      searchProfile: 'archive',
      user: ADA,
      appConfig: HIDDEN
    });
    expect(picked).toEqual({ searchProfile: 'archive', fixed: false });
  });
});

describe('a list read that fails for a while (5xx, timeout, network)', () => {
  afterEach(() => jest.restoreAllMocks());

  /** A clock the test moves on. */
  function fakeClock() {
    let now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    return ms => {
      now += ms;
    };
  }

  test.each([
    ['iFinder answers 503', () => 503],
    [
      'the read runs past its deadline',
      () => Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    ],
    [
      'iFinder cannot be reached',
      () =>
        Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    ]
  ])(
    'Given %s, when a second profile-less call follows within 30 seconds, then it makes no read and searches the installation default',
    async (_case, failure) => {
      configurationAnswer = failure;
      await iFinderService.search({ query: 'a', user: ADA, chatId: 'project-1' });
      await iFinderService.search({ query: 'b', user: ADA, chatId: 'project-1' });
      expect(configurationReads()).toBe(1);
      expect(searchedProfiles()).toEqual(['intranet', 'intranet']);
    }
  );

  test('Given a failed read, when 30 seconds have passed, then the next profile-less call reads again and picks the user choice', async () => {
    const advance = fakeClock();
    configurationAnswer = 500;
    expect(await iFinderService.defaultSearchProfileFor(ADA)).toBe('intranet');
    advance(TRANSIENT_FAILURE_TTL_MS - 1);
    expect(await iFinderService.defaultSearchProfileFor(ADA)).toBe('intranet');
    expect(configurationReads()).toBe(1);
    advance(2);
    configurationAnswer = configurationPayload(SOURCES(), b64('offers'));
    expect(await iFinderService.defaultSearchProfileFor(ADA)).toBe('offers');
    expect(configurationReads()).toBe(2);
  });

  test('Given a failed read, when the picker lists the profiles within 30 seconds, then it still asks iFinder: only profile-less calls skip the read', async () => {
    configurationAnswer = 500;
    await iFinderService.defaultSearchProfileFor(ADA);
    configurationAnswer = configurationPayload(SOURCES(), b64('offers'));
    const listing = await iFinderScopes.listScopes({ user: ADA, app: null });
    expect(listing.defaultScope).toBe('offers');
    expect(configurationReads()).toBe(2);
  });

  test('Given a slow list read, when a search names no profile, then it waits at most the read timeout and searches the installation default', async () => {
    configure({ timeout: 100 });
    configurationAnswer = options =>
      new Promise((_resolve, reject) => {
        // A stand-in for the throttled fetch's own deadline.
        setTimeout(
          () => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })),
          options.timeout
        );
      });
    const started = Date.now();
    await iFinderService.search({ query: 'a', user: ADA, chatId: 'project-1' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(throttledFetchMock.mock.calls[0][2].timeout).toBe(100);
    expect(searchedProfiles()).toEqual(['intranet']);
  });
});

describe('a caller that leaves while the list is read', () => {
  /** A list read that never answers until the test is done. */
  const hangingRead = () => new Promise(() => {});

  test('Given the list read in flight, when the caller aborts, then the search ends promptly and no search request is sent', async () => {
    configurationAnswer = hangingRead;
    const controller = new AbortController();
    const search = iFinderService.search({
      query: 'a',
      user: ADA,
      chatId: 'project-1',
      signal: controller.signal
    });
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await expect(search).rejects.toMatchObject({ kind: 'aborted' });
    expect(searchedProfiles()).toEqual([]);
  });

  test('Given the list read in flight, when the caller of a document link aborts, then the lookup ends and no link search is sent', async () => {
    configurationAnswer = hangingRead;
    const controller = new AbortController();
    const lookup = iFinderService.resolveDocumentLink({
      documentId: 'doc-1',
      user: ADA,
      signal: controller.signal
    });
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await expect(lookup).rejects.toMatchObject({ kind: 'aborted' });
    const linkSearches = throttledFetchMock.mock.calls.filter(([, url]) =>
      String(url).includes('action=search')
    );
    expect(linkSearches).toEqual([]);
  });

  test('Given a caller that aborted, when the list read fails, then the failure is not remembered for other calls', async () => {
    configurationAnswer = hangingRead;
    const controller = new AbortController();
    const pending = iFinderService.defaultSearchProfileFor(ADA, { signal: controller.signal });
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
    iFinderSearchProfiles.reset();
    configurationAnswer = configurationPayload(SOURCES(), b64('offers'));
    expect(await iFinderService.defaultSearchProfileFor(ADA)).toBe('offers');
  });
});
