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
 * fall back without a profile (`iFinderService.defaultSearchProfileFor`), which
 * read the user's list from the cache only and never ask iFinder for it.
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

/** How many requests asked iFinder for the user's configuration. */
function configurationReads() {
  return throttledFetchMock.mock.calls.filter(([, url]) =>
    String(url).includes('action=getconfiguration')
  ).length;
}

beforeEach(() => {
  throttledFetchMock.mockReset();
  throttledFetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ results: [], metadata: { totalHits: 0 } }),
    text: async () => ''
  });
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

  test('Given the user list is not cached, when a tool call names no profile, then it searches the installation default and makes no extra iFinder request for the list', async () => {
    const resolved = await resolveToolSearchProfile({ user: ADA, appConfig: null });
    expect(resolved).toEqual({ searchProfile: 'intranet', fixed: false });
    expect(configurationReads()).toBe(0);
  });

  test('Given an app default and a cached user choice, when a tool call names no profile, then the user choice is searched', async () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const resolved = await resolveToolSearchProfile({
      user: ADA,
      appConfig: appWith({ defaultScope: 'archive' })
    });
    expect(resolved.searchProfile).toBe('offers');
  });

  test('Given an app default and no cached list, when a tool call names no profile, then the app default is searched when the allow-list offers it', async () => {
    configure({ allowedSearchProfiles: ['archive'] });
    const resolved = await resolveToolSearchProfile({
      user: ADA,
      appConfig: appWith({ defaultScope: 'archive' })
    });
    expect(resolved.searchProfile).toBe('archive');
    expect(configurationReads()).toBe(0);
  });

  test('Given an anonymous caller, when the cached default is asked for, then it is the installation default', () => {
    expect(cachedDefaultSearchProfile({ user: { id: 'anonymous' } })).toBe('intranet');
    expect(cachedDefaultSearchProfile({})).toBe('intranet');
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

  test('Given no cached list, when a search names no profile, then it searches the installation default without reading the list', async () => {
    await iFinderService.search({ query: 'report', user: ADA, chatId: 'project-1' });
    expect(searchedProfiles()).toEqual(['intranet']);
    expect(configurationReads()).toBe(0);
  });

  test('Given an expired cached list, when the default is asked for, then the installation default is used', () => {
    cacheProfiles(ADA, profilesOf(SOURCES(), b64('offers')));
    const key = `${cfg.baseUrl}::${cfg.searchProfileApplication}::${ADA.id}`;
    iFinderSearchProfiles.cache.get(key).expiresAt = Date.now() - 1;
    expect(iFinderSearchProfiles.peekUserSearchProfiles({ user: ADA, baseUrl: BASE_URL })).toBe(
      null
    );
    expect(iFinderService.defaultSearchProfileFor(ADA)).toBe('intranet');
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
