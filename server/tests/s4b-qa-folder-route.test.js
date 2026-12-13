// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S4b QA: E4 for a folder facet (`POST /api/integrations/ifinder/facets/{facetId}/_search`
 * with `node`), end to end, where `ifinderBrowserRoutes.tree.test.js` and its
 * neighbours leave gaps:
 *
 * - `sSearchTerm` is the checked `q` (trimmed by the schema; blank is `*`),
 *   never the raw body, and a `q` full of URL syntax adds no parameter;
 * - U+001F in every place of a level or value (alone, at either end, as
 *   `]\u001F[`), and U+001E, U+0085 and DEL, are refused before iFinder is
 *   asked;
 * - E1 `capabilities.tree` is one record per installation: one user's
 *   unreadable answer hides the folder view for another, and another user's
 *   success brings it back; a timeout, the client leaving and a dropped
 *   connection leave it offered;
 * - `complete` at `limit - 1`, `limit` and `limit + 1`, above the cap of
 *   1000, with a child left out, and with the S4a prefix on the top level;
 * - a level of 501 characters is refused by the schema;
 * - no log line at any level (debug included) holds the folder level, the
 *   query or a filter value, whatever iFinder answers.
 *
 * Same setup as the route test: a real express app on a real socket against
 * the golden iFinder stand-in serving the folder corpus. Tests that make many
 * calls take a user of their own (one rate budget each).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { jest } from '@jest/globals';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const EVE = { id: 'user-eve', name: 'Eve', email: 'eve@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA, EVE] });

const { startBrowserApp, post, get, MOUNT } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { FOLDER_FACET, FOLDER_QUERY, facetEntriesFixture, folderCorpus, wideFolderCorpus } =
  await import('./helpers/ifinderFolderCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { resetTreeAvailability } = await import('../services/integrations/iFinderFacetEntries.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

jest.setTimeout(30_000);

const standIn = await startIFinderStandIn({
  resultSet: folderCorpus(),
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});

const users = { ada: ADA, eve: EVE };
const app = await startBrowserApp({ router, errorHandler, users });

/** A signed-in user of their own, for a test that makes many calls. */
function freshUser(name) {
  users[name] = {
    id: `user-${name}`,
    name,
    email: `${name}@example.com`,
    groups: ['authenticated']
  };
  return { 'x-test-user': name };
}

const AS_ADA = { 'x-test-user': 'ada' };
const AS_EVE = { 'x-test-user': 'eve' };
const SEP = '\u001F';
const FOLDER_PATH = `/facets/${FOLDER_FACET}/_search`;
const folderChildren = (body, headers = AS_ADA) => post(app.url, FOLDER_PATH, body, headers);
const treeFor = async headers => (await get(app.url, '/profiles', headers)).body.capabilities;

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
const outcomes = () =>
  (recorded['ihub.ifinder.browser.requests'] || []).map(
    ([, labels]) => labels['ihub.ifinder.outcome']
  );

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
const records = [];
const originalLogger = {};

/** The `getfacetentries` calls the stand-in answered. */
const folderCalls = () =>
  standIn.requests.filter(request => request.query.action === 'getfacetentries');
const issuesOf = body => (body.errors ?? []).map(({ pointer, code }) => [pointer, code]);

/** The folder corpus with `count` more folders at the top level, one document each. */
function topWideCorpus(count) {
  const corpus = folderCorpus();
  const [template] = corpus.documents;
  for (let index = 1; index <= count; index++) {
    const document = {
      ...template,
      id: `folder:top-${index}`,
      fields: { ...template.fields, navigationTree: [`Ordner ${String(index).padStart(2, '0')}`] }
    };
    corpus.documents.push(document);
    corpus.profileDocuments.contracts.push(document.id);
  }
  return corpus;
}

beforeAll(() => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
});

afterAll(async () => {
  for (const level of LEVELS) logger[level] = originalLogger[level];
  resetTreeAvailability();
  await app.close();
  await standIn.close();
  await h.close();
});

beforeEach(() => {
  h.reset();
  standIn.reset();
  standIn.useResultSet(folderCorpus());
  h.setPlatform({
    iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
  });
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  resetTreeAvailability();
  recorded = fakeMeter();
  records.length = 0;
});

describe('sSearchTerm is the checked q', () => {
  test('Given q with blanks around it, then sSearchTerm is q trimmed, as the schema checked it, and the counts follow it', async () => {
    const res = await folderChildren({ q: `   ${FOLDER_QUERY}\t `, node: [] });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([{ value: 'Wiki', label: 'Wiki', count: 12 }]);
    expect(folderCalls()[0].query.sSearchTerm).toBe(FOLDER_QUERY);
  });

  test.each([
    ['blank', { q: '   ' }],
    ['empty', { q: '' }],
    ['absent', {}]
  ])('Given q %s, then sSearchTerm is * and every document counts', async (_, body) => {
    const res = await folderChildren({ ...body, node: [] });
    expect(res.status).toBe(200);
    expect(folderCalls()[0].query.sSearchTerm).toBe('*');
    expect(res.body.items.map(child => child.count)).toEqual([40, 25, 3]);
  });

  test('Given q full of URL syntax and parameter names, then it is exactly one sSearchTerm and no other parameter appears or changes', async () => {
    const q = 'x&sFilter=raw&sFilter0=++a|[b]&sName=other&sPath=Fileshare&profileId=YQ==#start=0';
    await folderChildren({ q, node: ['Wiki'] });
    const [asked] = folderCalls();
    expect(asked.query.sSearchTerm).toBe(q);
    expect(Object.keys(asked.query).sort()).toEqual(
      [
        'action',
        'appLanguage',
        'hierarchicalFacets',
        'profileId',
        'sName',
        'sPath',
        'sSearchTerm',
        'searchprofile.applications'
      ].sort()
    );
    expect(asked.query.sName).toBe(FOLDER_FACET);
    expect(asked.query.sPath).toBe('Wiki');
    expect(asked.query.profileId).toBe(Buffer.from('contracts').toString('base64'));
  });
});

describe('U+001F and other control characters are refused before iFinder is asked', () => {
  test.each([
    ['U+001F alone', SEP],
    ['U+001F at the start', `${SEP}Wiki`],
    ['U+001F at the end', `Wiki${SEP}`],
    ['the level separator in brackets', `a]${SEP}[b`],
    ['U+001E (iFinder marks a raw backslash with it)', 'Wiki\u001E'],
    ['U+0085 (next line, a C1 control)', 'Wiki\u0085'],
    ['DEL', 'Wiki\u007F'],
    ['NUL', 'Wiki\u0000']
  ])(
    'Given %s in a level and in a filter value, then 400 UNSUPPORTED_CHARACTERS at both pointers',
    async (_, text) => {
      const res = await folderChildren({
        node: ['Wiki', text],
        filters: [{ facet: 'creators.keyword', values: ['ok', text] }]
      });
      expect(res.status).toBe(400);
      expect(issuesOf(res.body).sort()).toEqual(
        [
          ['/filters/0/values/1', 'UNSUPPORTED_CHARACTERS'],
          ['/node/1', 'UNSUPPORTED_CHARACTERS']
        ].sort()
      );
      expect(folderCalls()).toEqual([]);
      expect(JSON.stringify(res.body)).not.toContain(text);
    }
  );

  test('Given a level of 501 characters, then 400 too_big at its pointer and iFinder is not asked', async () => {
    const res = await folderChildren({ node: ['Wiki', 'a'.repeat(501)] });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/node/1', 'too_big']]);
    expect(folderCalls()).toEqual([]);
  });
});

describe('E1 capabilities.tree is per installation, never per user', () => {
  test("Given Ada's folder call answered unreadably, then Eve's E1 reports tree false too; after Eve's folder call is read, Ada's E1 reports tree true", async () => {
    standIn.inject({ on: 'facetEntries', status: 200, body: { results: 'x' } });
    const failed = await folderChildren({ node: [] });
    expect(failed.status).toBe(502);
    expect(failed.body.details).toEqual({ reason: 'unreadable' });
    expect(await treeFor(AS_EVE)).toEqual({ tree: false });
    expect(await treeFor(AS_ADA)).toEqual({ tree: false });

    const read = await folderChildren({ node: [] }, AS_EVE);
    expect(read.status).toBe(200);
    expect(await treeFor(AS_ADA)).toEqual({ tree: true });
  });

  test('Given the folder view hidden after an unreadable answer, then E4 does not short-circuit: the next folder call of any user is still sent to iFinder', async () => {
    standIn.inject({ on: 'facetEntries', status: 200, body: { results: 'x' } });
    await folderChildren({ node: [] });
    expect(await treeFor(AS_EVE)).toEqual({ tree: false });
    const res = await folderChildren({ node: [] }, AS_EVE);
    expect(res.status).toBe(200);
    expect(res.body.items.map(child => child.value)).toEqual(['Wiki', 'Fileshare', 'Exchange']);
    // The stand-in records the requests it answered itself (not an injected fault's).
    expect(folderCalls().at(-1).bearer.claims.sub).toBe(EVE.email);
  });

  test('Given iFinder holds the folder call beyond the interactive timeout, then 504 and the folder view stays offered', async () => {
    h.setPlatform({
      iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 300 }
    });
    standIn.inject({ on: 'facetEntries', hold: true });
    const res = await folderChildren({ node: [] });
    expect(res.status).toBe(504);
    await standIn.hangUp('facetEntries');
    expect(await treeFor(AS_ADA)).toEqual({ tree: true });
  });

  test('Given iFinder drops the connection of the folder call, then 502 UPSTREAM_ERROR (not IFINDER_FACET_UNAVAILABLE), outcome upstream_error, and the folder view stays offered', async () => {
    standIn.inject({ on: 'facetEntries', destroy: true });
    const res = await folderChildren({ node: ['Wiki'] });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('UPSTREAM_ERROR');
    expect(outcomes()).toEqual(['upstream_error']);
    expect(await treeFor(AS_ADA)).toEqual({ tree: true });
  });

  test('Given the client leaves while the folder call is in flight, then the folder view stays offered', async () => {
    standIn.inject({ on: 'facetEntries', hold: true });
    const req = http.request(`${app.url}${MOUNT}${FOLDER_PATH}`, {
      method: 'POST',
      headers: { ...AS_ADA, 'content-type': 'application/json' }
    });
    req.on('error', () => {});
    req.end(JSON.stringify({ node: ['Wiki'] }));
    await standIn.arrived('facetEntries');
    req.destroy();
    await standIn.hangUp('facetEntries');
    for (let n = 0; n < 200 && outcomes().length === 0; n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(outcomes()).toEqual(['aborted']);
    expect(await treeFor(AS_ADA)).toEqual({ tree: true });
  });
});

describe('complete and limit', () => {
  test.each([
    [19, true, 19],
    [20, false, 20],
    [21, false, 20]
  ])(
    'Given a level of %d children and limit 20, then complete is %s and %d children are answered',
    async (count, complete, answered) => {
      standIn.useResultSet(wideFolderCorpus(count));
      const res = await folderChildren({ node: ['Wiki', 'Viele'], limit: 20 });
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(answered);
      expect(res.body.complete).toBe(complete);
    }
  );

  test('Given limit above the cap of 1000 and 1001 children, then 1000 are answered and complete is false', async () => {
    standIn.useResultSet(wideFolderCorpus(1001));
    const res = await folderChildren({ node: ['Wiki', 'Viele'], limit: 5000 });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1000);
    expect(res.body.complete).toBe(false);
  });

  test('Given iFinder answers a child the browser cannot show among few, then it is left out and complete is false', async () => {
    standIn.inject({
      on: 'facetEntries',
      status: 200,
      body: {
        results: [
          {
            ...facetEntriesFixture('root.json').results[0],
            facets: [
              { term: 'Wiki', count: '40' },
              { term: 'Bidi\u202Eexe', count: '2' }
            ]
          }
        ]
      }
    });
    const res = await folderChildren({ node: [] });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([{ value: 'Wiki', label: 'Wiki', count: 40 }]);
    expect(res.body.complete).toBe(false);
  });

  test.each([
    ['Ord', 20, 20, false],
    ['Wi', 20, 1, false],
    ['ord', 100, 30, true],
    ['WI', 100, 1, true],
    ['zz', 100, 0, true]
  ])(
    'Given 33 top folders and the prefix %j with limit %d, then %d children are answered and complete is %s (the level, not the matches, decides)',
    async (prefix, limit, answered, complete) => {
      standIn.useResultSet(topWideCorpus(30));
      const res = await folderChildren({ prefix, limit }, freshUser(`prefix-${prefix}-${limit}`));
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(answered);
      expect(res.body.complete).toBe(complete);
      for (const child of res.body.items) {
        expect(child.label.toLowerCase().startsWith(prefix.toLowerCase())).toBe(true);
      }
      // The prefix is never sent to iFinder.
      expect(JSON.stringify(folderCalls()[0].query)).not.toContain(prefix);
    }
  );
});

describe('no log line at any level holds the folder level, the query or a filter value', () => {
  test('Given sentinels, when the folder call answers, is unreadable, refused, fails, times out and is dropped, then no log line at any level, debug included, holds one of them or a parameter name', async () => {
    const LEVEL = 'SENTINEL-level-d1b7';
    const QUERY = 'SENTINEL-query-0f3a';
    const VALUE = 'SENTINEL-value-8c55';
    const headers = freshUser('logs');
    const body = {
      q: QUERY,
      node: ['Wiki', LEVEL],
      filters: [{ facet: 'creators.keyword', values: [VALUE] }]
    };
    const statuses = [];
    statuses.push((await folderChildren(body, headers)).status);
    for (const fault of [
      { status: 200, body: { results: [{ facetname: FOLDER_FACET, x: LEVEL }] } },
      { status: 403, body: { message: `no ${LEVEL} ${QUERY}` } },
      { status: 400, body: { message: `Invalid action [${VALUE}]!` } },
      { status: 500, body: { message: `failed ${LEVEL}` } },
      { destroy: true }
    ]) {
      standIn.inject({ on: 'facetEntries', ...fault });
      statuses.push((await folderChildren(body, headers)).status);
    }
    expect(statuses).toEqual([200, 502, 502, 502, 502, 502]);
    expect(records.length).toBeGreaterThan(0);
    const text = JSON.stringify(records.map(({ level, args }) => [level, args]));
    for (const leak of [
      LEVEL,
      QUERY,
      VALUE,
      'sPath',
      'sSearchTerm',
      'sFilter',
      'internal-api/v2/search?'
    ]) {
      expect(text).not.toContain(leak);
    }
  });
});
