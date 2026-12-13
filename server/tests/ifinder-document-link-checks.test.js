// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The checks of the iFinder `files` connector and of the document link lookup
 * (slice S1a, security review #1 and #8), against a stand-in iFinder that
 * records every request:
 *
 *   - the grant comes first (#1): a user whose groups do not grant iFinder is
 *     refused with 403 `INTEGRATION_NOT_GRANTED` before the id is even looked
 *     at, and before any request to iFinder;
 *   - the document link lookup runs in the checked search profile (#8): the
 *     profile, else the installation's default, is sent as `profileId`, the
 *     Base64 of the id the server checked;
 *   - the hit must be the document asked for (#8): a hit that names another id
 *     is "not found", and its access link is never followed.
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import configCache from '../configCache.js';
import ifinderFiles from '../services/integrations/protocols/native/connectors/ifinder/files.js';
import iFinderTokenProvider from '../services/integrations/iFinderTokenProvider.js';
import iFinderService, { hitIsDocument } from '../services/integrations/iFinderService.js';
import { installationsFor } from './helpers/installedIFinder.js';
import { idsOfQuery } from './helpers/ifinderIdQuery.js';

const GRANTED = {
  id: 'user-ada',
  email: 'ada@example.com',
  groups: ['users'],
  permissions: { integrations: new Set(['ifinder']) }
};
const NOT_GRANTED = {
  id: 'user-bob',
  email: 'bob@example.com',
  groups: ['users'],
  permissions: { integrations: new Set(['ihub']) }
};

/**
 * What the stand-in's link search names as the hit's id (the one asked for, another, or none), and
 * whether the hit carries an access link (`noLink`: a document iFinder keeps only the text of).
 */
const hit = { id: 'asked', noLink: false };
const requests = [];
let server;
let baseUrl;

function standIn(req, res) {
  const url = new URL(req.url, 'http://stand-in');
  requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
  if (url.pathname === '/internal-api/v2/search') {
    const asked = idsOfQuery(url.searchParams.get('sSearchTerm') || '')?.[0];
    const named = hit.id === 'asked' ? asked : hit.id;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        documents: [
          {
            ...(named === undefined ? {} : { id: named }),
            links: hit.noLink
              ? [{ type: 'PREVIEW', url: 'internal-api/v2/preview' }]
              : [{ type: 'ACCESS', url: `internal-api/v2/docs?id=${encodeURIComponent(asked)}` }]
          }
        ]
      })
    );
    return;
  }
  if (url.pathname === '/internal-api/v2/docs') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('the document');
    return;
  }
  res.writeHead(404);
  res.end();
}

const base64 = value => Buffer.from(value, 'utf8').toString('base64');
/** The document link searches (not the `getconfiguration` call the profile check makes). */
const linkSearches = () =>
  requests.filter(
    entry => entry.path === '/internal-api/v2/search' && entry.query.action === 'search'
  );

const originals = {};
before(async () => {
  server = http.createServer(standIn);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
});
beforeEach(() => {
  requests.length = 0;
  hit.id = 'asked';
  hit.noLink = false;
  originals.getIntegrations = configCache.getIntegrations;
  originals.authorization = iFinderTokenProvider.getAuthorizationHeader;
  const installations = installationsFor({
    iFinder: { baseUrl, defaultSearchProfile: 'standard' }
  });
  configCache.getIntegrations = () => ({ data: installations, etag: 'test' });
  iFinderTokenProvider.getAuthorizationHeader = async () => 'Bearer test';
  iFinderService.resetConfig();
});
afterEach(() => {
  configCache.getIntegrations = originals.getIntegrations;
  iFinderTokenProvider.getAuthorizationHeader = originals.authorization;
  iFinderService.resetConfig();
});

describe('Given a user whose groups do not grant iFinder, when the files connector is asked for a document, then 403 INTEGRATION_NOT_GRANTED before anything else', () => {
  for (const [label, call] of [
    ['content (original)', ref => ifinderFiles.content({ ref, user: NOT_GRANTED })],
    ['content (text)', ref => ifinderFiles.content({ ref, user: NOT_GRANTED, format: 'text' })],
    ['details', ref => ifinderFiles.metadata({ ref, user: NOT_GRANTED })]
  ]) {
    it(`${label}: refused with no iFinder request`, async () => {
      await assert.rejects(call({ id: 'doc-a' }), error => {
        assert.equal(error.status, 403);
        assert.equal(error.code, 'INTEGRATION_NOT_GRANTED');
        return true;
      });
      assert.deepEqual(requests, []);
    });

    it(`${label}: the grant is checked before the id, so an invalid id is a 403, not a 400`, async () => {
      await assert.rejects(call({ id: 'a"||*:*||"b', scope: 'secret' }), error => {
        assert.equal(error.status, 403);
        assert.equal(error.code, 'INTEGRATION_NOT_GRANTED');
        return true;
      });
      assert.deepEqual(requests, []);
    });
  }
});

describe('Given a checked search profile, when the download link of a document is looked up, then the lookup runs in that profile', () => {
  it('a named profile is sent as `profileId`, the Base64 of its id', async () => {
    const link = await iFinderService.resolveDocumentLink({
      documentId: 'doc-a',
      user: GRANTED,
      searchProfile: 'legal'
    });
    assert.match(link, /docs\?id=doc-a$/);
    assert.equal(linkSearches()[0].query.profileId, base64('legal'));
  });

  it("without a named profile the installation's default is sent", async () => {
    await iFinderService.resolveDocumentLink({ documentId: 'doc-a', user: GRANTED });
    assert.equal(linkSearches()[0].query.profileId, base64('standard'));
  });

  it('the files connector passes the profile it checked', async () => {
    const content = await ifinderFiles.content({
      ref: { id: 'doc-a', scope: 'standard' },
      user: GRANTED
    });
    content.stream?.resume?.();
    assert.equal(linkSearches()[0].query.profileId, base64('standard'));
  });
});

describe('Given the link search answers with a hit, when the hit names its id, then it must be the document asked for', () => {
  it('a hit naming another document is "not found", and its access link is not followed', async () => {
    hit.id = 'doc-other';
    await assert.rejects(
      iFinderService.resolveDocumentLink({ documentId: 'doc-a', user: GRANTED }),
      /not found/i
    );
    await assert.rejects(
      ifinderFiles.content({ ref: { id: 'doc-a' }, user: GRANTED }),
      error => error.status === 404
    );
    assert.deepEqual(
      requests.filter(entry => entry.path === '/internal-api/v2/docs'),
      []
    );
  });

  it('a hit naming the document, or naming no id at all, is taken', async () => {
    for (const named of ['asked', undefined]) {
      requests.length = 0;
      hit.id = named;
      await assert.doesNotReject(
        iFinderService.resolveDocumentLink({ documentId: 'doc-a', user: GRANTED }),
        `hit id ${named}`
      );
      assert.deepEqual(
        linkSearches().map(entry => entry.query.sSearchTerm),
        ['_id:"doc\\-a"'],
        `hit id ${named}`
      );
      // The files connector follows the hit's access link to the document.
      const content = await ifinderFiles.content({ ref: { id: 'doc-a' }, user: GRANTED });
      content.stream?.resume?.();
      assert.deepEqual(
        requests
          .filter(entry => entry.path === '/internal-api/v2/docs')
          .map(entry => entry.query.id),
        ['doc-a'],
        `hit id ${named}`
      );
    }
  });

  it('hitIsDocument reads `id` and `document.id`, as a value or a list', () => {
    assert.equal(hitIsDocument({ id: 'doc-a' }, 'doc-a'), true);
    assert.equal(hitIsDocument({ id: ['doc-a'] }, 'doc-a'), true);
    assert.equal(hitIsDocument({ document: { id: 'doc-a' } }, 'doc-a'), true);
    assert.equal(hitIsDocument({ id: 'doc-b' }, 'doc-a'), false);
    assert.equal(hitIsDocument({ id: ['doc-b', 'doc-c'] }, 'doc-a'), false);
    assert.equal(hitIsDocument({ document: { id: 'doc-b' } }, 'doc-a'), false);
    assert.equal(hitIsDocument({ links: [] }, 'doc-a'), true);
    assert.equal(hitIsDocument({ id: 42 }, '42'), true);
  });
});

describe('Given a document iFinder offers no original of, when the files connector is asked for the original, then it says so', () => {
  it('the error is marked `noOriginal`, keeps status 500 (the browser falls back to the text on it), and no document is fetched', async () => {
    hit.noLink = true;
    await assert.rejects(
      ifinderFiles.content({ ref: { id: 'doc-a' }, user: GRANTED }),
      error => error.noOriginal === true && error.status === 500
    );
    assert.deepEqual(
      requests.filter(entry => entry.path === '/internal-api/v2/docs'),
      []
    );
  });

  it('a document that is not found is a 404 without the mark', async () => {
    hit.id = 'doc-other';
    await assert.rejects(
      ifinderFiles.content({ ref: { id: 'doc-a' }, user: GRANTED }),
      error => error.status === 404 && error.noOriginal === undefined
    );
  });
});
