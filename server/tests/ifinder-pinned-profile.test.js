// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The search profile a request names is checked like a profile picked in the
 * chat input (`iFinderScopes.validateScope`).
 *
 *  - The iFinder browser's search (E3, `POST /api/integrations/ifinder/documents/_search`)
 *    never replaces a profile either: when the installation pins its default
 *    (`allowUserSearchProfileChange: false`), a request naming another profile is
 *    refused with the pinned one as the only one available, and a request
 *    naming none searches the pinned one. (The project pickers it replaces,
 *    gone with S6c, searched the pinned profile instead, as the chat input's
 *    check `validateScope` still does: `integrationScopes.test.js`.)
 *  - The files routes (`/api/integrations/ifinder/files/:id?scope=&appId=`)
 *    never replace a profile (reviewer finding M1): a document request names
 *    the profile the document was found in, so a profile the user may not ask
 *    for is refused, even where the installation pins another. A profile an
 *    app the user may use pins or defaults to is accepted when the request
 *    names the app (`appId`).
 *  - A profile outside the admin's allow-list is refused with 403
 *    `INTEGRATION_SCOPE_NOT_ALLOWED` and `details.available` before any search.
 *  - When the user's own list of profiles cannot be read, the files routes
 *    accept only the configured default and an app's profile: a profile whose
 *    access cannot be confirmed is not passed on (fail-closed), while the chat
 *    input's check keeps passing it on.
 *
 * Unless a test says otherwise, iFinder lists the user's profiles as
 * `standard`, `legal` and `secret` (`USER_PROFILES`).
 *
 * Checked against a fake iFinder that records the profile of every search in
 * its URL (`…/search-profiles/{profile}/_search`).
 *
 * Slice S1a of the iFinder project browser (control C3, finding K2).
 */
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { createHarness } from './helpers/ifinderTierHarness.js';

const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };

const h = await createHarness({ users: [ADA] });
const { ifinder } = h;
const { default: integrationRegistry } =
  await import('../services/integrations/definitions/IntegrationRegistry.js');
const { registerConnector } =
  await import('../services/integrations/protocols/native/connectors/index.js');
const { default: ifinderFiles } =
  await import('../services/integrations/protocols/native/connectors/ifinder/files.js');
const { default: filesRoutes } = await import('../routes/integrations/files.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { fetchSourceFile } = await import('../services/chatFiles/fileSources.js');
const { default: browserRouter } = await import('../routes/integrations/ifinderBrowser.js');
const { startBrowserApp, get, post } = await import('./helpers/ifinderBrowserApp.js');
const { default: iFinderScopes } = await import('../services/integrations/scopes/iFinderScopes.js');
const browser = await startBrowserApp({ router: browserRouter, errorHandler, users: { ada: ADA } });
const AS_ADA = { 'x-test-user': 'ada' };

/** The search profiles iFinder lists for the user, unless a test makes the list unreadable. */
const USER_PROFILES = ['standard', 'legal', 'secret'];

const here = path.dirname(fileURLToPath(import.meta.url));
const IFINDER_DEFINITION = JSON.parse(
  fs.readFileSync(
    path.join(
      here,
      '..',
      'defaults',
      'integration-definitions',
      'com.intrafind__ifinder',
      'integration.json'
    ),
    'utf8'
  )
);

/** E3 as Ada. */
const browserSearch = body => post(browser.url, '/documents/_search', body, AS_ADA);
/** E2 as Ada. */
const browserProfile = profileId => get(browser.url, `/profiles/${profileId}`, AS_ADA);

/** The profiles of the searches iFinder received, in order. */
const searchedProfiles = () =>
  ifinder
    .calls('search')
    .map(entry => /\/search-profiles\/([^/]+)\/_search$/.exec(entry.path)?.[1]);

function filesApp(user) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/integrations', filesRoutes);
  app.use(errorHandler);
  return app;
}

/** P is pinned: users may not pick another profile. */
function pinProfile() {
  h.setPlatform({
    iFinder: {
      baseUrl: ifinder.url,
      defaultSearchProfile: 'pinned',
      allowUserSearchProfileChange: false
    }
  });
}

/** Users may pick, but only from the allow-list. */
function allowList() {
  h.setPlatform({
    iFinder: {
      baseUrl: ifinder.url,
      defaultSearchProfile: 'standard',
      allowedSearchProfiles: ['standard', 'legal']
    }
  });
}

const originalRegistryGet = integrationRegistry.get;
after(async () => {
  await browser.close();
  await h.close();
});
beforeEach(() => {
  h.reset();
  ifinder.setSearchProfiles(USER_PROFILES);
  iFinderSearchProfiles.reset();
  ifinder.addDocument('doc-a', { title: 'Lease agreement', content: 'lease terms' });
  integrationRegistry.get = id =>
    id === IFINDER_DEFINITION.id ? { definition: IFINDER_DEFINITION } : null;
  registerConnector({ id: 'ifinder', actions: {}, files: ifinderFiles });
});
afterEach(() => {
  integrationRegistry.get = originalRegistryGet;
});

describe('Given a pinned profile P and a request naming profile Q, when the browser searches, then it refuses Q and never searches it', () => {
  it('the browser search refuses Q with 403 INTEGRATION_SCOPE_NOT_ALLOWED and P as the one available, before any search', async () => {
    pinProfile();
    const res = await browserSearch({ q: 'lease', profileId: 'other' });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED');
    assert.deepEqual(res.body.details, { available: ['pinned'] });
    assert.deepEqual(searchedProfiles(), []);
  });

  it('a search without a profile searches the pinned one', async () => {
    pinProfile();
    const res = await browserSearch({ q: 'lease' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.profileId, 'pinned');
    assert.deepEqual(searchedProfiles(), ['pinned']);
  });

  it('a search naming P searches P', async () => {
    pinProfile();
    const res = await browserSearch({ q: 'lease', profileId: 'pinned' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(searchedProfiles(), ['pinned']);
  });
});

describe('Given a pinned profile P, when the files routes are asked for a document in profile Q, then they refuse it rather than read P', () => {
  it('`?scope=` naming another profile is refused with 403 INTEGRATION_SCOPE_NOT_ALLOWED and P as the one available', async () => {
    pinProfile();
    for (const url of [
      '/api/integrations/ifinder/files/doc-a?scope=other',
      '/api/integrations/ifinder/files/doc-a/content?scope=other'
    ]) {
      const res = await request(filesApp(ADA)).get(url);
      assert.equal(res.status, 403, `${url}: ${res.text}`);
      assert.match(res.headers['content-type'], /^application\/problem\+json/);
      assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED', url);
      assert.deepEqual(res.body.details?.available, ['pinned'], url);
    }
    assert.deepEqual(searchedProfiles(), []);
    assert.deepEqual(ifinder.calls('docs'), []);
  });

  it('`?scope=` naming the pinned profile is read in it', async () => {
    pinProfile();
    const res = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=pinned'
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.title, 'Lease agreement');
    assert.deepEqual(searchedProfiles(), ['pinned']);
  });
});

describe('Given an app that pins a profile outside the allow-list, when the files route is asked for a document in it, then the app decides', () => {
  /** The `chat` app (which the harness's groups may use) and `hidden` (which they may not) pin `profile`. */
  function appPins(profile) {
    h.configCache.setCacheEntry('config/apps.json', [
      {
        id: 'chat',
        name: { en: 'Chat' },
        enabled: true,
        integrations: { ifinder: { pinnedScope: profile } }
      },
      {
        id: 'hidden',
        name: { en: 'Hidden' },
        enabled: true,
        integrations: { ifinder: { pinnedScope: profile } }
      }
    ]);
  }
  afterEach(() =>
    h.configCache.setCacheEntry('config/apps.json', [
      { id: 'chat', name: { en: 'Chat' }, enabled: true }
    ])
  );

  it("with `appId` of an app the user may use, the app's profile is read", async () => {
    allowList();
    appPins('app-only');
    const res = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=app-only&appId=chat'
    );
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(searchedProfiles(), ['app-only']);
  });

  it('without `appId`, or with an app the user may not use, it is refused before any search', async () => {
    allowList();
    appPins('app-only');
    for (const suffix of ['', '&appId=hidden', '&appId=missing']) {
      const res = await request(filesApp(ADA)).get(
        `/api/integrations/ifinder/files/doc-a?scope=app-only${suffix}`
      );
      assert.equal(res.status, 403, `${suffix}: ${res.text}`);
      assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED');
      assert.deepEqual(res.body.details?.available?.sort(), ['legal', 'standard']);
    }
    assert.deepEqual(searchedProfiles(), []);
  });

  describe("Given a hit found in the app's profile, when it is attached to a chat of the app, then the server reads it in that profile", () => {
    /** The source a chat attaches (`{ source: { kind, ref } }` of the chat file route). */
    const HIT = {
      kind: 'ifinder-document',
      ref: { documentId: 'doc-a', searchProfile: 'app-only' }
    };
    /** The document reads iFinder received, with the profile of each. */
    const documentReads = () =>
      ifinder
        .calls('docs')
        .map(entry => /\/search-profiles\/([^/]+)\/docs\//.exec(entry.path)?.[1]);
    /** The reads of the user's profile list (`getconfiguration`). */
    const profileListReads = () =>
      ifinder.requests.filter(entry => entry.query?.action === 'getconfiguration');

    it('with the app (`appId`), the document is read in the app profile', async () => {
      allowList();
      appPins('app-only');
      // The stand-in has no download link search: the original answers 404, so the text is read.
      const fetched = await fetchSourceFile({ source: HIT, user: ADA, appId: 'chat' });
      assert.match(fetched.bytes.toString('utf8'), /lease terms/);
      assert.deepEqual(documentReads(), ['app-only']);
    });

    it('without the app, it is refused with 403 SOURCE_FORBIDDEN, and not asked for again as text', async () => {
      allowList();
      appPins('app-only');
      await assert.rejects(fetchSourceFile({ source: HIT, user: ADA }), {
        status: 403,
        code: 'SOURCE_FORBIDDEN'
      });
      assert.deepEqual(documentReads(), []);
      assert.equal(profileListReads().length, 1);
    });
  });

  it('an `appId` of an unusable shape is a 400', async () => {
    allowList();
    const res = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=legal&appId=..%2Fx'
    );
    assert.equal(res.status, 400, res.text);
    assert.deepEqual(searchedProfiles(), []);
  });
});

describe('a profile outside the allow-list', () => {
  // Was the picker search and metadata lookup; E2 (a profile's configuration) refuses the same way.
  it('is refused by the browser search and profile read with 403 INTEGRATION_SCOPE_NOT_ALLOWED, before any search', async () => {
    allowList();
    for (const call of [
      () => browserSearch({ q: 'lease', profileId: 'secret' }),
      () => browserProfile('secret')
    ]) {
      const res = await call();
      assert.equal(res.status, 403, JSON.stringify(res.body));
      assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED');
      assert.deepEqual(res.body.details?.available?.sort(), ['legal', 'standard']);
    }
    assert.deepEqual(searchedProfiles(), []);
  });

  it('is refused by the files routes with 403 INTEGRATION_SCOPE_NOT_ALLOWED, before any iFinder document call', async () => {
    allowList();
    for (const url of [
      '/api/integrations/ifinder/files/doc-a?scope=secret',
      '/api/integrations/ifinder/files/doc-a/content?scope=secret'
    ]) {
      const res = await request(filesApp(ADA)).get(url);
      assert.equal(res.status, 403, `${url}: ${res.text}`);
      assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED', url);
      assert.deepEqual(res.body.details?.available?.sort(), ['legal', 'standard'], url);
    }
    assert.deepEqual(searchedProfiles(), []);
    assert.deepEqual(ifinder.calls('docs'), []);
  });

  it('Given a user whose listed profiles leave out the configured default, when the files route refuses a profile, then `available` names the listed profiles and the default, which is read as asked', async () => {
    allowList();
    // iFinder lists `legal` and `secret`; the allow-list keeps `legal` only.
    ifinder.setSearchProfiles(['legal', 'secret']);
    iFinderSearchProfiles.reset();

    const refused = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=secret'
    );
    const opened = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=standard'
    );

    assert.equal(refused.status, 403, refused.text);
    assert.equal(refused.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED');
    assert.deepEqual(refused.body.details?.available?.sort(), ['legal', 'standard']);
    assert.equal(opened.status, 200, opened.text);
    assert.deepEqual(searchedProfiles(), ['standard']);
  });

  it('an allowed profile is searched as asked', async () => {
    allowList();
    const picked = await browserSearch({ q: 'lease', profileId: 'legal' });
    assert.equal(picked.status, 200, JSON.stringify(picked.body));
    const opened = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=legal'
    );
    assert.equal(opened.status, 200, opened.text);
    assert.deepEqual(searchedProfiles(), ['legal', 'legal']);
  });
});

describe("Given the user's profile list cannot be read, when the files routes are asked for a document in a profile, then only a profile that is confirmed is read", () => {
  /** iFinder answers the profile list with 404: the user's profiles are unknown. */
  function listUnreadable() {
    ifinder.setSearchProfiles(null);
    iFinderSearchProfiles.reset();
  }
  /** No allow-list narrows the profiles; `standard` is the configured default. */
  function noAllowList() {
    h.setPlatform({ iFinder: { baseUrl: ifinder.url, defaultSearchProfile: 'standard' } });
  }
  const urls = scope => [
    `/api/integrations/ifinder/files/doc-a?scope=${scope}`,
    `/api/integrations/ifinder/files/doc-a/content?scope=${scope}`
  ];
  afterEach(() =>
    h.configCache.setCacheEntry('config/apps.json', [
      { id: 'chat', name: { en: 'Chat' }, enabled: true }
    ])
  );

  it('without an allow-list, a profile other than the default is refused with 403 INTEGRATION_SCOPE_NOT_ALLOWED and the default as the one available, before any search', async () => {
    noAllowList();
    listUnreadable();
    for (const url of urls('legal')) {
      const res = await request(filesApp(ADA)).get(url);
      assert.equal(res.status, 403, `${url}: ${res.text}`);
      assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED', url);
      assert.deepEqual(res.body.details?.available, ['standard'], url);
    }
    assert.deepEqual(searchedProfiles(), []);
    assert.deepEqual(ifinder.calls('docs'), []);
  });

  it('with an allow-list, an allow-listed profile is refused too, as the user may lack it', async () => {
    allowList();
    listUnreadable();
    for (const url of urls('legal')) {
      const res = await request(filesApp(ADA)).get(url);
      assert.equal(res.status, 403, `${url}: ${res.text}`);
      assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED', url);
      assert.deepEqual(res.body.details?.available, ['standard'], url);
    }
    assert.deepEqual(searchedProfiles(), []);
    assert.deepEqual(ifinder.calls('docs'), []);
  });

  it('the configured default is read in', async () => {
    noAllowList();
    listUnreadable();
    const res = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=standard'
    );
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(searchedProfiles(), ['standard']);
  });

  it('the profile a usable app pins or starts in is read in, when the request names the app', async () => {
    noAllowList();
    listUnreadable();
    h.configCache.setCacheEntry('config/apps.json', [
      {
        id: 'chat',
        name: { en: 'Chat' },
        enabled: true,
        integrations: { ifinder: { pinnedScope: 'app-pinned' } }
      }
    ]);
    const pinned = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=app-pinned&appId=chat'
    );
    assert.equal(pinned.status, 200, pinned.text);
    h.configCache.setCacheEntry('config/apps.json', [
      {
        id: 'chat',
        name: { en: 'Chat' },
        enabled: true,
        integrations: { ifinder: { defaultScope: 'app-default' } }
      }
    ]);
    const started = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=app-default&appId=chat'
    );
    assert.equal(started.status, 200, started.text);
    assert.deepEqual(searchedProfiles(), ['app-pinned', 'app-default']);
  });

  it('the control case: once the list is read and holds the profile, it is read in', async () => {
    noAllowList();
    const res = await request(filesApp(ADA)).get(
      '/api/integrations/ifinder/files/doc-a?scope=legal'
    );
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(searchedProfiles(), ['legal']);
  });

  // Ran through the project picker, which used the chat input's check, until S6c removed it.
  it("the chat input's check keeps passing an unconfirmed profile on (its shared check is unchanged)", async () => {
    noAllowList();
    listUnreadable();
    const result = await iFinderScopes.validateScope({ scopeId: 'legal', user: ADA, app: null });
    assert.deepEqual(result, { ok: true, scopeId: 'legal', fixed: false });
  });

  it('the browser search, unlike the chat input, refuses the unconfirmed profile before any search', async () => {
    noAllowList();
    listUnreadable();
    const res = await browserSearch({ q: 'lease', profileId: 'legal' });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'INTEGRATION_SCOPE_NOT_ALLOWED');
    assert.deepEqual(searchedProfiles(), []);
  });
});
