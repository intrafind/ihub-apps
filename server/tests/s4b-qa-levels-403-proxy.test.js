// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S4b QA: the behaviour the coordinator decided for the fix round after S4b,
 * and defects the QA round found: folder levels of 500 characters, iFinder's
 * 403, levels iFinder trims, and the proxy route of the folder call. These
 * tests failed on `8b562a40c` and pass after the fix round.
 *
 * Decided:
 * - a folder level may hold up to 500 characters (plan 4.2 and 4.5), in
 *   `node` and in the terms the parser keeps, not 256;
 * - iFinder's 403 on `getfacetentries` is the caller's grant, not a property
 *   of the installation: it answers 502 `IFINDER_FACET_UNAVAILABLE`
 *   `reason: forbidden` for that request only, and E1 keeps `tree: true` for
 *   every user. Only `unreadable` and `unsupported` hide the folder view.
 *
 * Found:
 * - iFinder trims `sPath` (`ParameterHelper.getStringParameter`, Java
 *   `String.trim`, U+001F included): a first level with a leading blank, a
 *   last level with a trailing blank, or a blank last level reach iFinder as
 *   another folder. E4 must refuse such a `node`, or send it so that iFinder
 *   reads exactly its levels; and a child the parser answers must survive
 *   being sent back as the last level.
 * - The proxy decision (`httpConfig.js` `describeProxyRouting` \u2192
 *   `matchesProxyPattern`) tests `proxy.urlPatterns` against the whole URL,
 *   query string included; the folder call puts the user's level, query and
 *   filter values there, so the user's text decides whether iFinder is called
 *   through the proxy (with the user's bearer token).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { jest } from '@jest/globals';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const EVE = { id: 'user-eve', name: 'Eve', email: 'eve@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA, EVE] });

const { startBrowserApp, post, get } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { FOLDER_FACET, facetEntriesFixture, folderCorpus } =
  await import('./helpers/ifinderFolderCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { getFacetEntries, isTreeAvailable, parseFacetEntries, resetTreeAvailability } =
  await import('../services/integrations/iFinderFacetEntries.js');
const { outcomeOf } = await import('../services/integrations/ifinder/IFinderError.js');
const { describeProxyRouting } = await import('../utils/httpConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

jest.setTimeout(30_000);

const SEP = '\u001F';

const standIn = await startIFinderStandIn({
  resultSet: folderCorpus(),
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const users = { ada: ADA, eve: EVE };
const app = await startBrowserApp({ router, errorHandler, users });
const AS_ADA = { 'x-test-user': 'ada' };
const AS_EVE = { 'x-test-user': 'eve' };
const FOLDER_PATH = `/facets/${FOLDER_FACET}/_search`;
const folderChildren = (body, headers = AS_ADA) => post(app.url, FOLDER_PATH, body, headers);
const treeFor = async headers => (await get(app.url, '/profiles', headers)).body.capabilities;
const folderCalls = () =>
  standIn.requests.filter(request => request.query.action === 'getfacetentries');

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

/** Java's `String.trim`: every code point up to U+0020 at both ends. */
const javaTrim = value => value.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');

/** The levels iFinder reads from an `sPath` (`getStringParameter`: blank is "", else trimmed). */
function levelsIFinderReads(sPath) {
  const read = javaTrim(sPath ?? '');
  return read === '' ? [] : read.split(SEP);
}

const blockOf = facets => ({
  facetname: FOLDER_FACET,
  datepicker: false,
  expanded: false,
  hasMore: false,
  hasMonolingual: false,
  hierarchical: true,
  termSort: '',
  facets
});

afterAll(async () => {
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
});

describe('decided: a folder level may hold 500 characters', () => {
  test.each([257, 300, 500])(
    'Given a level of %d characters, then E4 sends it to iFinder as it is',
    async length => {
      const level = 'a'.repeat(length);
      const res = await folderChildren({ node: ['Wiki', level] });
      expect(res.status).toBe(200);
      expect(folderCalls()).toHaveLength(1);
      expect(folderCalls()[0].query.sPath).toBe(`Wiki${SEP}${level}`);
    }
  );

  test('Given a level of 500 two-unit characters (code points, as the schema counts), then E4 sends it', async () => {
    const level = '\u{1F4C1}'.repeat(500);
    const res = await folderChildren({ node: [level] });
    expect(res.status).toBe(200);
    expect(folderCalls()[0].query.sPath).toBe(level);
  });

  test.each([257, 300, 500])(
    'Given iFinder answers a child of %d characters, then the parser keeps it',
    length => {
      const term = 'b'.repeat(length);
      const level = parseFacetEntries(
        { results: [blockOf([{ term, count: '4' }])] },
        { facet: FOLDER_FACET, node: ['Wiki'] }
      );
      expect(level).toEqual({ items: [{ value: term, label: term, count: 4 }], dropped: 0 });
    }
  );
});

describe("decided: iFinder's 403 is the caller's, not the installation's", () => {
  test('Given iFinder answers 403 to the folder call, then 502 IFINDER_FACET_UNAVAILABLE forbidden, outcome forbidden, and the installation still offers the folder view', async () => {
    standIn.inject({ on: 'facetEntries', status: 403, body: { message: 'not allowed' } });
    const res = await folderChildren({ node: ['Wiki'] });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('IFINDER_FACET_UNAVAILABLE');
    expect(res.body.details).toEqual({ reason: 'forbidden' });
    expect(
      recorded['ihub.ifinder.browser.requests'].map(([, l]) => l['ihub.ifinder.outcome'])
    ).toEqual(['forbidden']);
    expect(isTreeAvailable(standIn.baseUrl)).toBe(true);
    expect(await treeFor(AS_EVE)).toEqual({ tree: true });
    expect(await treeFor(AS_ADA)).toEqual({ tree: true });
  });

  test('Given getFacetEntries against a socket answering 403, then it rejects with reason forbidden and records nothing for the installation', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end('{"message":"no"}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      const error = await getFacetEntries({
        user: ADA,
        config: { baseUrl, timeout: 5000 },
        profileId: 'contracts',
        facet: FOLDER_FACET,
        treeFacets: [FOLDER_FACET],
        node: [],
        query: '*',
        language: 'de',
        filters: []
      }).then(
        () => new Error('The call succeeded'),
        failure => failure
      );
      expect(error.details).toEqual({ reason: 'forbidden' });
      expect(outcomeOf(error)).toBe('forbidden');
      expect(isTreeAvailable(baseUrl)).toBe(true);
    } finally {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  });
});

describe('found: iFinder trims sPath', () => {
  test.each([
    ['a first level with a leading blank', [' Wiki']],
    ['a last level with a trailing blank', ['Wiki', 'PSO ']],
    ['a single level with blanks around it', [' Wiki ']],
    ['a blank last level', ['Wiki', ' ']],
    ['a blank only level', [' ']],
    ['a last level ending in several blanks', ['Wiki', 'PSO   ']]
  ])(
    'Given %s, then E4 either refuses the node (400) or iFinder reads exactly its levels, never another folder',
    async (_, node) => {
      const res = await folderChildren({ node });
      const verdict =
        res.status === 400
          ? 'refused'
          : JSON.stringify(levelsIFinderReads(folderCalls()[0]?.query.sPath));
      expect(['refused', JSON.stringify(node)]).toContain(verdict);
    }
  );

  test.each([
    ['the top level', [], ' Wiki'],
    ['the top level', [], 'Wiki '],
    ['a folder', ['Wiki'], 'PSO ']
  ])(
    'Given iFinder answers a child of %s with a blank at its edge, then it is left out, or iFinder reads it back as that child when it is opened',
    (_, node, term) => {
      const level = parseFacetEntries(
        { results: [blockOf([{ term, count: '3' }])] },
        { facet: FOLDER_FACET, node }
      );
      for (const child of level.items) {
        const opened = [...node, child.value];
        expect(levelsIFinderReads(opened.join(SEP))).toEqual(opened);
      }
    }
  );
});

describe('found: the user decides the proxy route of the folder call', () => {
  test('Given proxy.urlPatterns that do not name the iFinder host, when a folder level, the query or a filter value holds text a pattern matches, then the folder call is routed as one without that text', async () => {
    const received = [];
    const server = http.createServer((req, res) => {
      received.push(req.url);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(facetEntriesFixture('root.json')));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const call = overrides =>
      getFacetEntries({
        user: ADA,
        config: { baseUrl, timeout: 5000 },
        profileId: 'contracts',
        facet: FOLDER_FACET,
        treeFacets: [FOLDER_FACET],
        node: [],
        query: '*',
        language: 'de',
        filters: [],
        ...overrides
      });
    try {
      await call({});
      await call({ node: ['api.openai.com'] });
      await call({ query: 'api.openai.com' });
    } finally {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
    const proxy = {
      enabled: true,
      http: 'http://proxy.example.com:3128',
      https: 'http://proxy.example.com:3128',
      noProxy: [],
      urlPatterns: ['api\\.openai\\.com']
    };
    const [plain, ...withText] = received.map(
      target => describeProxyRouting(`${baseUrl}${target}`, proxy).decision
    );
    expect(plain).toBe('excluded');
    expect(withText).toEqual([plain, plain]);
  });
});
