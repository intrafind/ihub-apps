// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No search content leaves the iFinder code paths through a side channel: the
 * terms of a search, the body iFinder answers a failed request with, and the
 * signed-in user's e-mail (the iFinder JWT subject here, `jwtSubjectField:
 * "email"`) appear in no log record at any level, no progress event, no error
 * `detail` and no audit summary.
 *
 * How: every method of the logger is replaced by a recorder (so `debug` and
 * `silly` count too, whatever the configured level), progress events are read
 * off the run event bus (`observeEmittedEnvelopes`), audit entries are
 * recorded in place of the audit log, and a stand-in iFinder answers a search
 * with hits, with none, or with 400 / 500 and a body that echoes the terms.
 * Then a search runs through the project picker, the iFinder service and a
 * saved search (`ifinder-query` item) read for a chat.
 *
 * Slice S1a of the iFinder project browser (control C4, finding K1).
 */
import { jest } from '@jest/globals';
import http from 'node:http';

const QUERY_SENTINEL = 'zqsentinelquery81f3';
const BODY_SENTINEL = 'zq-sentinel-upstream-body-2a77';
const EMAIL = 'zq-sentinel-mail-5d2f@example.com';
const SENTINELS = [QUERY_SENTINEL, BODY_SENTINEL, EMAIL];

/** Audit entries, without the request object. */
const audits = [];
jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAuditDurably: async () => {},
  logAudit: ({ req: _req, ...entry } = {}) => {
    audits.push(entry);
    return entry;
  },
  flushAuditLog: async () => {},
  queryAuditLog: async () => ({ entries: [], total: 0 }),
  cleanupAuditLog: async () => {},
  startAuditCleanupScheduler: () => {},
  stopAuditCleanupScheduler: () => {},
  getAuditLogRetentionDefault: () => 90
}));

const { createHarness } = await import('./helpers/ifinderTierHarness.js');

const ADA = { id: 'user-ada', name: 'Ada', email: EMAIL, groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { default: logger } = await import('../utils/logger.js');
const { observeEmittedEnvelopes } = await import('../services/loop/RunStream.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { getItemText } = await import('../services/knowledge/ItemTextService.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { auditItemName } = await import('../services/projects/projectAudit.js');
const { resolveToolSearchProfile } =
  await import('../services/integrations/scopes/iFinderScopes.js');
const { default: browserRouter } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const browser = await startBrowserApp({ router: browserRouter, errorHandler, users: { ada: ADA } });
/** A search of the iFinder browser (E3) as Ada; it replaced the project picker (S6c). */
const browserSearch = q => post(browser.url, '/documents/_search', { q }, { 'x-test-user': 'ada' });

// --- the stand-in iFinder -----------------------------------------------------

/** How the stand-in answers a search: `ok`, `empty`, or an HTTP status. */
let searchMode = 'ok';
const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';

function standIn(req, res) {
  const url = new URL(req.url, 'http://stand-in');
  let raw = '';
  req.on('data', chunk => (raw += chunk));
  req.on('end', () => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      if (typeof searchMode === 'number') {
        // iFinder echoes the query in its error bodies.
        return json(searchMode, {
          error: `${BODY_SENTINEL}: cannot parse '${QUERY_SENTINEL}'`,
          request: raw
        });
      }
      const hits =
        searchMode === 'empty'
          ? []
          : [{ document: { id: ['doc-1'], title: ['Lease agreement'] }, metadata: { score: 1 } }];
      return json(200, { results: hits, metadata: { total_hits: hits.length, took: 1 } });
    }
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.includes('/docs/')) {
      return json(200, {
        document: { id: 'doc-1', title: 'Lease agreement', content: 'The lease runs a year.' },
        metadata: { took: 1 }
      });
    }
    return json(404, { error: `${BODY_SENTINEL} not found` });
  });
}

const server = http.createServer(standIn);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const STAND_IN_URL = `http://127.0.0.1:${server.address().port}`;

// --- what is recorded -----------------------------------------------------------

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly', 'log', 'trace'];
const records = [];
const originalLogger = {};
const envelopes = [];
let stopObserving;

function serialized(value) {
  return JSON.stringify(value, (_key, inner) =>
    inner instanceof Error
      ? { message: inner.message, stack: inner.stack, ...inner }
      : inner instanceof Set
        ? [...inner]
        : inner
  );
}

/** The sentinels a value contains. */
function sentinelsIn(value) {
  const text = serialized(value) || '';
  return SENTINELS.filter(sentinel => text.includes(sentinel));
}

/** Every recorded log line, progress event and audit entry that holds a sentinel. */
function leaks() {
  return [
    ...records.filter(entry => sentinelsIn(entry.args).length > 0),
    ...envelopes.filter(envelope => sentinelsIn(envelope).length > 0),
    ...audits.filter(entry => sentinelsIn(entry).length > 0)
  ];
}

const route = {
  create: h.handlersFor('post', '/api/projects'),
  addItem: h.handlersFor('post', '/api/projects/:projectId/items')
};

beforeAll(() => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
  stopObserving = observeEmittedEnvelopes(envelope => envelopes.push(envelope));
});

afterAll(async () => {
  stopObserving?.();
  await browser.close();
  for (const level of LEVELS) logger[level] = originalLogger[level];
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await h.close();
});

beforeEach(() => {
  h.reset();
  h.setPlatform({ iFinder: { baseUrl: STAND_IN_URL, defaultSearchProfile: 'standard' } });
  searchMode = 'ok';
  records.length = 0;
  envelopes.length = 0;
  audits.length = 0;
});

/** A project of Ada's holding one saved search for the sentinel. */
async function projectWithSavedSearch() {
  const created = await h.drive(route.create, {
    user: ADA,
    method: 'POST',
    body: { name: 'Leases' }
  });
  expect(created.statusCode).toBe(201);
  const item = {
    id: 'itm_saved',
    kind: 'ifinder-query',
    name: 'Saved search',
    ref: { query: QUERY_SENTINEL, searchProfile: 'standard' },
    storage: 'link',
    pinned: false,
    status: 'ready',
    error: null,
    provenance: { origin: 'linked', by: { id: ADA.id, name: ADA.name }, at: '2026-12-03' }
  };
  const project = await getProjectRepository().mutate(created.body.id, p => ({
    ...p,
    items: [item]
  }));
  return { project, item: project.items[0] };
}

describe('Given a sentinel query, when a search succeeds, fails with 400 and fails with 500, and a saved search misses, then no log record at any level, no progress event and no error `detail` contains the sentinel', () => {
  test('a search that succeeds, through the iFinder browser and the iFinder service', async () => {
    const picked = await browserSearch(QUERY_SENTINEL);
    expect(picked.status).toBe(200);
    expect(picked.body.items).toHaveLength(1);

    const found = await iFinderService.search({
      query: QUERY_SENTINEL,
      chatId: 'chat-privacy',
      user: ADA
    });
    expect(found.results).toHaveLength(1);

    expect(records.length).toBeGreaterThan(0);
    expect(envelopes.length).toBeGreaterThan(0);
    expect(leaks()).toEqual([]);
  });

  test.each([400, 500])(
    'a search iFinder answers with %i and a body echoing the terms',
    async status => {
      searchMode = status;
      const picked = await browserSearch(QUERY_SENTINEL);
      expect(picked.status).toBeGreaterThanOrEqual(400);
      expect(sentinelsIn(picked.body)).toEqual([]);
      expect(sentinelsIn(picked.body.detail)).toEqual([]);

      let thrown;
      try {
        await iFinderService.search({ query: QUERY_SENTINEL, chatId: 'chat-privacy', user: ADA });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown.message).toMatch(new RegExp(`status ${status}`));
      expect(sentinelsIn({ message: thrown.message, stack: thrown.stack })).toEqual([]);

      expect(records.length).toBeGreaterThan(0);
      expect(leaks()).toEqual([]);
    }
  );

  test('a saved search that finds nothing, read for a chat, reads as an empty text (no matches now)', async () => {
    const { project, item } = await projectWithSavedSearch();
    searchMode = 'empty';
    const read = await getItemText(project, item, {
      user: ADA,
      chatId: 'chat-privacy',
      language: 'en'
    });
    expect(read.text).toBe('');
    expect(leaks()).toEqual([]);
  });

  test.each([['is answered with 500', 500, 'SOURCE_FAILED']])(
    'a saved search that %s, read for a chat',
    async (_label, mode, code) => {
      const { project, item } = await projectWithSavedSearch();
      searchMode = mode;
      let thrown;
      try {
        await getItemText(project, item, { user: ADA, chatId: 'chat-privacy', language: 'en' });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown.code).toBe(code);
      expect(sentinelsIn({ message: thrown.message, code: thrown.code })).toEqual([]);
      expect(records.some(entry => entry.level === 'warn')).toBe(true);
      expect(leaks()).toEqual([]);
    }
  );

  test('a saved search added to a project is audited by its kind, not by its terms', async () => {
    const created = await h.drive(route.create, {
      user: ADA,
      method: 'POST',
      body: { name: 'Leases' }
    });
    const added = await h.drive(route.addItem, {
      user: ADA,
      method: 'POST',
      params: { projectId: created.body.id },
      body: { kind: 'ifinder-query', ref: { query: QUERY_SENTINEL } }
    });
    expect(added.statusCode).toBeLessThan(300);
    expect(audits.length).toBeGreaterThan(0);
    expect(leaks()).toEqual([]);
    expect(auditItemName({ kind: 'ifinder-query', name: QUERY_SENTINEL })).toBe('iFinder search');
    expect(auditItemName({ kind: 'url', name: 'Example' })).toBe('Example');
  });

  test('Given a user whose id is their login, when they search, then the debug line of the search does not hold the id', async () => {
    // An OIDC or proxy installation can take the login (an e-mail) as the user id.
    const LOGIN_ID = 'zq-sentinel-login-7c1e@example.com';
    await iFinderService.search({
      query: 'lease',
      chatId: 'chat-privacy',
      user: { ...ADA, id: LOGIN_ID }
    });
    const searching = records.filter(entry => entry.args[0] === 'Searching in profile');
    expect(searching).toEqual([
      {
        level: 'debug',
        args: ['Searching in profile', expect.objectContaining({ queryLength: 'lease'.length })]
      }
    ]);
    expect(serialized(searching)).not.toContain(LOGIN_ID);
    expect(searching[0].args[1]).not.toHaveProperty('userId');
    // No profile id on a log line either (plan 4.8, control C21).
    expect(searching[0].args[1]).not.toHaveProperty('profileId');
  });

  test('the e-mail the iFinder token is issued for is never logged', async () => {
    await iFinderService.search({ query: 'lease', chatId: 'chat-privacy', user: ADA });
    const sentTo = records.filter(entry => serialized(entry.args).includes(EMAIL));
    expect(sentTo).toEqual([]);
  });
});

describe('Given a sentinel search profile, when the iFinder service searches, reads a document and reads facet values, then no log line at any level holds the profile id (plan 4.8, C21, security review L2)', () => {
  const PROFILE_SENTINEL = 'zq-sentinel-profile-41b9';
  const profileLeaks = () =>
    records.filter(entry => serialized(entry.args).includes(PROFILE_SENTINEL));

  beforeEach(() => {
    h.setPlatform({
      iFinder: { baseUrl: STAND_IN_URL, defaultSearchProfile: PROFILE_SENTINEL }
    });
  });

  test('Given a search that succeeds and one iFinder answers with 500, when they run, then no log line holds the profile', async () => {
    await iFinderService.search({ query: 'lease', chatId: 'chat-privacy', user: ADA });
    searchMode = 500;
    await expect(
      iFinderService.search({ query: 'lease', chatId: 'chat-privacy', user: ADA })
    ).rejects.toThrow();
    expect(records.length).toBeGreaterThan(0);
    expect(profileLeaks()).toEqual([]);
  });

  test('Given a document read and a facet value read, when they run, then no log line holds the profile', async () => {
    await iFinderService.getContent({ documentId: 'doc-1', chatId: 'chat-privacy', user: ADA });
    await iFinderService
      .getFacetValues({ facet: 'author', chatId: 'chat-privacy', user: ADA })
      .catch(() => {});
    expect(records.length).toBeGreaterThan(0);
    expect(profileLeaks()).toEqual([]);
  });

  test('Given a chat bound to the profile and a model that names another, when the tool resolves the profile, then the debug line names neither', async () => {
    const OTHER = 'zq-sentinel-profile-model-77d0';
    const resolved = await resolveToolSearchProfile({
      searchProfile: OTHER,
      integrationScopes: { ifinder: PROFILE_SENTINEL },
      user: ADA
    });
    expect(resolved.searchProfile).toBe(PROFILE_SENTINEL);
    const line = records.find(entry => String(entry.args[0]).startsWith('The model named'));
    expect(line).toBeDefined();
    expect(profileLeaks()).toEqual([]);
    expect(serialized(records)).not.toContain(OTHER);
  });
});
