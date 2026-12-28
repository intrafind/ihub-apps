// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Privacy sweep over every iFinder path a test can reach (slice S1a of the
 * iFinder project browser; plan section 4.8 and 6.3, controls C4 and C5,
 * finding K1).
 *
 * One sentinel search term, one sentinel document id and one sentinel e-mail
 * (the iFinder JWT subject, `jwtSubjectField: "email"`) run through:
 *
 *   - the iFinder browser's search (E3, `POST /api/integrations/ifinder/documents/_search`)
 *     with iFinder answering ok, no hits, 400, 500 and a dropped connection, and
 *     its restore of a stored id (`documentIds`). Until S6c these ran through the
 *     project picker (`/api/projects/pickers/ifinder/search` and `/metadata`);
 *   - `iFinderService.search` with a caller deadline (the timeout path);
 *   - the files routes (`/api/integrations/ifinder/files/:id[/content]`);
 *   - a saved search read for a chat (`ItemTextService` → `IFinderHandler`) ok,
 *     with no hits, 500 and a dropped connection, and `LocalKnowledgeProvider`;
 *   - an iFinder document item read for a chat;
 *   - the chat tool (`server/tools/iFinder.js`): search, getContent, getMetadata;
 *   - adding, editing, refreshing and removing `ifinder-*` items on the user and
 *     the admin project routes (the audit summaries).
 *
 * Everything that can carry the sentinels is recorded: every logger method at
 * every level (the methods are replaced, so `debug` counts whatever the level),
 * every run event (progress events among them), every audit entry, every thrown
 * error (message and stack) and every response body (the problem `detail`).
 *
 * The search term and the e-mail must appear nowhere: those tests are strict.
 *
 * The document id may not appear on a log line or an audit entry (plan 4.8:
 * "never a … document id … on any span, metric, log line or audit entry").
 * The S1a fix round removed the last of these lines (`iFinderService.js`,
 * `connectors/ifinder/files.js`, the error middleware, the audit summary), so
 * these tests are strict too. A
 * document id in a progress event, a thrown message or a response to the user
 * who asked for that very document is not covered by the rule and is not
 * asserted here.
 *
 * How to extend: add a step to `STEPS` (or a test that calls `run()`), and the
 * recorders below see whatever it logs, emits or audits.
 */
import { jest } from '@jest/globals';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';

const QUERY = 'zqsweepquery5c1d';
const DOC = 'zqsweepdoc-8e4f';
const BODY = 'zq-sweep-upstream-body-3a90';
const EMAIL = 'zq-sweep-mail-77b1@example.com';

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

const { createHarness, captureRoutes } = await import('./helpers/ifinderTierHarness.js');

const ADA = { id: 'user-ada', name: 'Ada', email: EMAIL, groups: ['authenticated'] };
const ROOT = {
  id: 'user-root',
  name: 'Root',
  email: 'root@example.com',
  isAdmin: true,
  isContentAdmin: true,
  groups: ['admins']
};
const h = await createHarness({ users: [ADA, ROOT] });

const { default: logger } = await import('../utils/logger.js');
const { observeEmittedEnvelopes } = await import('../services/loop/RunStream.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { evictItemText, getItemText } = await import('../services/knowledge/ItemTextService.js');
const { createSourceManager } = await import('../sources/index.js');
const { providerFor } = await import('../services/knowledge/registry.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { getProjectService } = await import('../services/projects/ProjectService.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { default: registerAdminProjectsRoutes } = await import('../routes/admin/projects.js');
const iFinderTool = await import('../tools/iFinder.js');
const { default: IFinderHandler } = await import('../sources/IFinderHandler.js');
const { default: integrationRegistry } =
  await import('../services/integrations/definitions/IntegrationRegistry.js');
const { registerConnector } =
  await import('../services/integrations/protocols/native/connectors/index.js');
const { default: ifinderFiles } =
  await import('../services/integrations/protocols/native/connectors/ifinder/files.js');
const { default: filesRoutes } = await import('../routes/integrations/files.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: browserRouter } = await import('../routes/integrations/ifinderBrowser.js');
const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const browser = await startBrowserApp({ router: browserRouter, errorHandler, users: { ada: ADA } });
/** E3 as Ada: a search, or the restore of stored ids (the body the client sends). */
const browserSearch = q => post(browser.url, '/documents/_search', { q }, { 'x-test-user': 'ada' });
const browserRestore = documentIds =>
  post(
    browser.url,
    '/documents/_search',
    { q: '', documentIds, facets: false },
    { 'x-test-user': 'ada' }
  );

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

// An admin group, so the admin project routes can be driven too.
{
  const groups = h.configCache.getGroups();
  const current = groups?.data?.groups || groups?.groups || {};
  h.configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        ...current,
        admins: {
          id: 'admins',
          name: 'Admins',
          permissions: {
            apps: ['*'],
            adminAccess: true,
            projects: true,
            projectSharing: true,
            integrations: ['*']
          }
        }
      }
    })
  );
}

// --- the stand-in iFinder ---------------------------------------------------------

const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';

/**
 * How the stand-in answers, per call: `ok`, `empty` (no hits), an HTTP status
 * (with a body that echoes the terms, the id and the request), or `reset`
 * (the connection is dropped without an answer).
 */
const mode = {};
function resetModes() {
  Object.assign(mode, { search: 'ok', metadata: 'ok', docs: 'ok', link: 'ok', content: 'ok' });
}
resetModes();

function standIn(req, res) {
  const url = new URL(req.url, 'http://stand-in');
  let raw = '';
  req.on('data', chunk => (raw += chunk));
  req.on('end', () => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const answer = (how, ok) => {
      if (how === 'reset') return req.socket.destroy();
      if (typeof how === 'number') {
        return json(how, {
          error: `${BODY}: cannot parse '${QUERY}' (document ${DOC})`,
          request: raw,
          path: url.pathname
        });
      }
      return ok(how);
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      const byId = raw.includes('_id:');
      return answer(byId ? mode.metadata : mode.search, how => {
        const hits =
          how === 'empty'
            ? []
            : [{ document: { id: [DOC], title: ['Lease agreement'] }, metadata: { score: 1 } }];
        json(200, { results: hits, metadata: { total_hits: hits.length, took: 1 } });
      });
    }
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.includes('/docs/')) {
      return answer(mode.docs, () =>
        json(200, {
          document: { id: DOC, title: 'Lease agreement', content: 'The lease runs a year.' },
          metadata: { took: 1 }
        })
      );
    }
    if (url.pathname === '/internal-api/v2/search') {
      if (url.searchParams.get('action') === 'getconfiguration') return json(404, {});
      // `noaccess`: the document is found, but iFinder offers no original of it.
      return answer(mode.link, how =>
        json(200, {
          documents: [
            {
              links:
                how === 'noaccess'
                  ? []
                  : [{ type: 'ACCESS', url: `internal-api/v2/docs?id=${encodeURIComponent(DOC)}` }]
            }
          ]
        })
      );
    }
    if (url.pathname === '/internal-api/v2/docs') {
      return answer(mode.content, () => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('The lease runs a year.');
      });
    }
    return json(404, {});
  });
}

const server = http.createServer(standIn);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const STAND_IN_URL = `http://127.0.0.1:${server.address().port}`;

// A port nothing listens on: the "iFinder cannot be reached" path.
const closed = http.createServer();
await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
const UNREACHABLE_URL = `http://127.0.0.1:${closed.address().port}`;
await new Promise(resolve => closed.close(resolve));

// --- what is recorded -----------------------------------------------------------------

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly', 'log', 'trace'];
const records = [];
const originalLogger = {};
const envelopes = [];
/** Thrown errors and response bodies of the steps. */
const outputs = [];
let stopObserving;

function serialized(value) {
  return (
    JSON.stringify(value, (_key, inner) =>
      inner instanceof Error
        ? { message: inner.message, stack: inner.stack, cause: inner.cause, ...inner }
        : inner instanceof Set
          ? [...inner]
          : inner
    ) || ''
  );
}

const holds = (value, sentinel) => serialized(value).includes(sentinel);

/** Where a sentinel appears, by channel, as short descriptions for the failure message. */
function where(sentinel) {
  return {
    logs: records
      .filter(entry => holds(entry.args, sentinel))
      .map(entry => `${entry.level}: ${entry.args[0]}`),
    events: envelopes.filter(envelope => holds(envelope, sentinel)).map(envelope => envelope?.type),
    audits: audits
      .filter(entry => holds(entry, sentinel))
      .map(entry => entry.summary || entry.action),
    outputs: outputs.filter(entry => holds(entry.value, sentinel)).map(entry => entry.what)
  };
}

const nowhere = { logs: [], events: [], audits: [], outputs: [] };

/** Run a step and record what it threw or answered. */
async function run(what, step) {
  try {
    const value = await step();
    outputs.push({ what, value });
    return { value };
  } catch (error) {
    outputs.push({ what, value: error });
    return { error };
  }
}

const route = {
  create: h.handlersFor('post', '/api/projects'),
  addItem: h.handlersFor('post', '/api/projects/:projectId/items'),
  patchItem: h.handlersFor('patch', '/api/projects/:projectId/items/:itemId'),
  refreshItem: h.handlersFor('post', '/api/projects/:projectId/items/:itemId/_refresh'),
  removeItem: h.handlersFor('delete', '/api/projects/:projectId/items/:itemId')
};
const admin = captureRoutes(registerAdminProjectsRoutes);
const adminRoute = (method, suffix) =>
  admin.routes.find(entry => entry.method === method && entry.routePath.endsWith(suffix)).handlers;
const adminRoutes = {
  create: adminRoute('post', '/api/admin/projects'),
  addItem: adminRoute('post', '/api/admin/projects/:id/items'),
  patchItem: adminRoute('patch', '/api/admin/projects/:id/items/:itemId'),
  removeItem: adminRoute('delete', '/api/admin/projects/:id/items/:itemId')
};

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

const originalRegistryGet = integrationRegistry.get;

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
  integrationRegistry.get = originalRegistryGet;
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await h.close();
});

function useStandIn(baseUrl = STAND_IN_URL) {
  h.setPlatform({ iFinder: { baseUrl, defaultSearchProfile: 'standard' } });
}

beforeEach(async () => {
  h.reset();
  useStandIn();
  resetModes();
  integrationRegistry.get = id =>
    id === IFINDER_DEFINITION.id ? { definition: IFINDER_DEFINITION } : null;
  registerConnector({ id: 'ifinder', actions: {}, files: ifinderFiles });
  // A read must reach iFinder in every test: no cached text or source answer.
  createSourceManager().getHandler('ifinder').clearCache();
  evictItemText();
  const repository = getProjectRepository();
  for (const owner of [ADA, ROOT]) {
    for (const project of await repository.listOwned(owner.id)) {
      await getProjectService().deleteProject(project.id);
    }
  }
  records.length = 0;
  envelopes.length = 0;
  audits.length = 0;
  outputs.length = 0;
});

/** A project of Ada's with the given stored items. */
async function projectWith(items) {
  const created = await h.drive(route.create, { user: ADA, method: 'POST', body: { name: 'P' } });
  expect(created.statusCode).toBe(201);
  const project = await getProjectRepository().mutate(created.body.id, p => ({
    ...p,
    items: items.map(item => ({
      storage: 'link',
      pinned: false,
      status: 'ready',
      error: null,
      provenance: { origin: 'linked', by: { id: ADA.id, name: ADA.name }, at: '2026-12-03' },
      ...item
    }))
  }));
  return project;
}

const savedSearch = {
  id: 'itm_saved',
  kind: 'ifinder-query',
  name: 'Saved search',
  ref: { query: QUERY, searchProfile: 'standard' }
};
const linkedDocument = {
  id: 'itm_doc',
  kind: 'ifinder-document',
  name: 'Lease agreement',
  ref: { documentId: DOC, searchProfile: 'standard' }
};
const CHAT = 'chat-sweep';

// --- the search term: strict --------------------------------------------------------------

describe('Given a sentinel query, when a search succeeds, fails with 400 and fails with 500, and a saved search misses, then no log record at any level, no progress event and no error `detail` contains the sentinel', () => {
  test.each([
    ['answers with a hit', 'ok', 200],
    ['finds nothing', 'empty', 200],
    ['answers 400 with a body echoing the terms', 400, null],
    ['answers 500 with a body echoing the terms', 500, null],
    ['drops the connection', 'reset', null]
  ])(
    'Given iFinder %s, when the browser searches for the sentinel, then the sentinel is nowhere',
    async (_label, how, status) => {
      mode.search = how;
      const { value: res } = await run('browser search', () => browserSearch(QUERY));
      if (status) expect(res.status).toBe(status);
      else expect(res.status).toBeGreaterThanOrEqual(400);
      expect(records.length).toBeGreaterThan(0);
      expect(where(QUERY)).toEqual(nowhere);
      expect(where(BODY)).toEqual(nowhere);
    }
  );

  test('Given a caller deadline that runs out, when the iFinder service searches for the sentinel, then the sentinel is nowhere', async () => {
    const slow = http.createServer(() => {});
    await new Promise(resolve => slow.listen(0, '127.0.0.1', resolve));
    try {
      useStandIn(`http://127.0.0.1:${slow.address().port}`);
      const { error } = await run('search with deadline', () =>
        iFinderService.search({
          query: QUERY,
          chatId: CHAT,
          user: ADA,
          signal: AbortSignal.timeout(150)
        })
      );
      expect(error).toBeInstanceOf(Error);
      expect(where(QUERY)).toEqual(nowhere);
    } finally {
      slow.closeAllConnections?.();
      await new Promise(resolve => slow.close(resolve));
    }
  });

  test('Given iFinder cannot be reached, when the iFinder service searches for the sentinel, then the sentinel is nowhere', async () => {
    useStandIn(UNREACHABLE_URL);
    const { error } = await run('search unreachable', () =>
      iFinderService.search({ query: QUERY, chatId: CHAT, user: ADA })
    );
    expect(error).toBeInstanceOf(Error);
    expect(where(QUERY)).toEqual(nowhere);
  });

  test.each([
    ['answers with a hit', 'ok'],
    ['finds nothing', 'empty'],
    ['answers 400', 400],
    ['answers 500', 500]
  ])(
    'Given iFinder %s, when the chat tool searches for the sentinel, then no log, event or audit holds it',
    async (_label, how) => {
      mode.search = how;
      await run('tool search', () =>
        iFinderTool.search({ query: QUERY, chatId: CHAT, user: ADA, appConfig: { id: 'chat' } })
      );
      // The tool's result goes to the model of the user who searched; only the
      // side channels are checked.
      const found = where(QUERY);
      expect({ ...found, outputs: [] }).toEqual(nowhere);
      expect(where(BODY).logs).toEqual([]);
    }
  );

  // 0 hits is "no matches now", an empty text (K6, S1b); a failure is
  // classified by its facts, not by its message (SOURCE_FAILED, not SOURCE_GONE).
  test.each([
    ['answers with a hit', 'ok', null],
    ['finds nothing', 'empty', null],
    ['answers 500', 500, 'SOURCE_FAILED'],
    ['drops the connection', 'reset', 'SOURCE_FAILED'],
    ['finds a document it cannot fetch', 'docs500', 'SOURCE_FAILED']
  ])(
    'Given iFinder %s, when a saved search for the sentinel is read for a chat, then the sentinel is nowhere',
    async (_label, how, code) => {
      if (how === 'docs500') mode.docs = 500;
      else mode.search = how;
      const project = await projectWith([savedSearch]);
      const { value, error } = await run('saved search read', () =>
        getItemText(project, project.items[0], { user: ADA, chatId: CHAT, language: 'en' })
      );
      if (code) expect(error?.code).toBe(code);
      else if (how === 'empty') expect(value.text).toBe('');
      else expect(value.text).toContain('The lease runs a year.');
      expect(where(QUERY)).toEqual(nowhere);
      expect(where(BODY)).toEqual(nowhere);
    }
  );

  test('Given a saved search for the sentinel that iFinder answers with 500, when the knowledge provider loads the project, then the unavailable entry does not hold the sentinel in its message', async () => {
    mode.search = 500;
    const project = await projectWith([savedSearch]);
    const { value } = await run('knowledge texts', () =>
      providerFor(project).texts(project, { user: ADA, chatId: CHAT, language: 'en' })
    );
    expect(value.texts).toEqual([]);
    expect(value.unavailable).toHaveLength(1);
    expect(value.unavailable[0].message).not.toContain(QUERY);
    expect({ ...where(QUERY), outputs: [] }).toEqual(nowhere);
  });

  test('Given iFinder answers 500, when IFinderHandler loads a search for the sentinel, then its error does not hold the sentinel', async () => {
    mode.search = 500;
    const { error } = await run('handler', () =>
      new IFinderHandler().loadContent({ query: QUERY, user: ADA, chatId: CHAT })
    );
    expect(error).toBeInstanceOf(Error);
    expect(where(QUERY)).toEqual(nowhere);
  });

  test('Given iFinder finds nothing, when IFinderHandler loads a search for the sentinel, then it answers an empty text that does not hold the sentinel', async () => {
    mode.search = 'empty';
    const { value, error } = await run('handler', () =>
      new IFinderHandler().loadContent({ query: QUERY, user: ADA, chatId: CHAT })
    );
    expect(error).toBeUndefined();
    expect(value.content).toBe('');
    expect(value.metadata.totalFound).toBe(0);
    // The handler's own answer names the search (`metadata.searchQuery`) for
    // its caller; no side channel does.
    expect({ ...where(QUERY), outputs: [] }).toEqual(nowhere);
  });

  test('Given a saved search for the sentinel, when it is added, renamed, given a new query, refreshed and removed on a user project, then no audit entry or log holds the terms', async () => {
    const created = await h.drive(route.create, {
      user: ADA,
      method: 'POST',
      body: { name: 'Leases' }
    });
    const projectId = created.body.id;
    const added = await h.drive(route.addItem, {
      user: ADA,
      method: 'POST',
      params: { projectId },
      body: { kind: 'ifinder-query', ref: { query: QUERY } }
    });
    expect(added.statusCode).toBeLessThan(300);
    const itemId = added.body.id;
    const params = { projectId, itemId };
    const renamed = await h.drive(route.patchItem, {
      user: ADA,
      method: 'PATCH',
      params,
      body: { ref: { query: `${QUERY} 2` } }
    });
    expect(renamed.statusCode).toBe(200);
    // A link item has nothing to refresh (501); the attempt is audited or not,
    // and either way without the terms.
    await h.drive(route.refreshItem, { user: ADA, method: 'POST', params });
    const removed = await h.drive(route.removeItem, { user: ADA, method: 'DELETE', params });
    expect(removed.statusCode).toBe(204);
    expect(audits.length).toBeGreaterThanOrEqual(3);
    expect({ ...where(QUERY), outputs: [] }).toEqual(nowhere);
  });

  test('Given a saved search for the sentinel, when it is added, changed and removed on an admin project, then no audit entry or log holds the terms', async () => {
    const created = await h.drive(adminRoutes.create, {
      user: ROOT,
      method: 'POST',
      body: { id: 'sweep-admin', name: { en: 'Sweep' }, enabled: true }
    });
    expect(created.statusCode).toBe(201);
    const params = { id: 'sweep-admin' };
    const added = await h.drive(adminRoutes.addItem, {
      user: ROOT,
      method: 'POST',
      params,
      body: { kind: 'ifinder-query', ref: { query: QUERY } }
    });
    expect(added.statusCode).toBeLessThan(300);
    const itemParams = { ...params, itemId: added.body.id };
    const changed = await h.drive(adminRoutes.patchItem, {
      user: ROOT,
      method: 'PATCH',
      params: itemParams,
      body: { ref: { query: `${QUERY} 2` } }
    });
    expect(changed.statusCode).toBe(200);
    const removed = await h.drive(adminRoutes.removeItem, {
      user: ROOT,
      method: 'DELETE',
      params: itemParams
    });
    expect(removed.statusCode).toBe(204);
    expect(audits.length).toBeGreaterThanOrEqual(3);
    expect({ ...where(QUERY), outputs: [] }).toEqual(nowhere);
  });
});

// --- the e-mail: strict -----------------------------------------------------------------

describe('Given the iFinder token is issued for the e-mail, when every reachable iFinder path runs, then no log line, event, audit entry or answer holds the e-mail', () => {
  test('search, metadata, files, saved search, document item and the chat tool', async () => {
    await run('browser search', () => browserSearch('lease'));
    await run('browser restore', () => browserRestore([DOC]));
    await run('files details', () =>
      request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}`)
    );
    await run('files content', () =>
      request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}/content`)
    );
    const project = await projectWith([savedSearch, linkedDocument]);
    for (const item of project.items) {
      await run('item read', () => getItemText(project, item, { user: ADA, chatId: CHAT }));
    }
    await run('tool content', () =>
      iFinderTool.getContent({ documentId: DOC, chatId: CHAT, user: ADA })
    );
    expect(records.length).toBeGreaterThan(0);
    expect(where(EMAIL)).toEqual(nowhere);
  });
});

// --- the document id: no log line, no audit entry ------------------------------------------

/** The steps that read the sentinel document; each must succeed before its leak is judged. */
const STEPS = {
  'the browser restoring the document (an _id: lookup)': async () => {
    const res = await browserRestore([DOC]);
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.documentId)).toEqual([DOC]);
  },
  'the files details route': async () => {
    const res = await request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}`);
    expect(res.status).toBe(200);
  },
  'the files content route': async () => {
    const res = await request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}/content`);
    expect(res.status).toBe(200);
  },
  'an iFinder document item read for a chat': async () => {
    const project = await projectWith([linkedDocument]);
    const { text } = await getItemText(project, project.items[0], { user: ADA, chatId: CHAT });
    expect(text).toContain('The lease runs a year.');
  },
  'a saved search that finds the document': async () => {
    const project = await projectWith([savedSearch]);
    const { text } = await getItemText(project, project.items[0], { user: ADA, chatId: CHAT });
    expect(text).toContain('The lease runs a year.');
  },
  'the chat tool reading the document': async () => {
    const content = await iFinderTool.getContent({ documentId: DOC, chatId: CHAT, user: ADA });
    expect(content.content).toContain('The lease runs a year.');
    const metadata = await iFinderTool.getMetadata({ documentId: DOC, chatId: CHAT, user: ADA });
    expect(metadata.title).toBe('Lease agreement');
  }
};

describe('Given a sentinel document id, when it is read through each iFinder path, then the path works', () => {
  test.each(Object.keys(STEPS))('%s answers', async name => {
    await STEPS[name]();
  });
});

describe('Given a sentinel document id, when it is read through each iFinder path, then no log line holds it (plan 4.8)', () => {
  // `iFinderService.js` and `connectors/ifinder/files.js` log the operation,
  // the status and the duration, never the document id or the user id.
  test.each(Object.keys(STEPS))('%s logs no document id', async name => {
    await STEPS[name]();
    expect(where(DOC).logs).toEqual([]);
  });

  test('Given iFinder cannot be reached, when a document is read, then no log line holds its id', async () => {
    // node-fetch's error message carries the full URL (`…/docs/<id>`);
    // `sendHttpFetch` rewrites it to the host and the reason before anyone logs it.
    useStandIn(UNREACHABLE_URL);
    const { error } = await run('content unreachable', () =>
      iFinderService.getContent({ documentId: DOC, chatId: CHAT, user: ADA })
    );
    expect(error).toBeInstanceOf(Error);
    expect(where(DOC).logs).toEqual([]);
  });

  test('Given iFinder answers 500 for the document content, when the files route is opened, then no log line holds the id', async () => {
    // The error middleware logs the route pattern, not `req.path`
    // (`/api/integrations/ifinder/files/<id>/content`), and the connector's
    // warn line carries the status, not the id.
    mode.content = 500;
    const res = await request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}/content`);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(res.body.detail).not.toContain(BODY);
    expect(where(DOC).logs).toEqual([]);
  });
});

describe('Given a sentinel document id, when iFinder refuses or cannot serve it, then no log line holds it (plan 4.8)', () => {
  // A failure's message names the document ("No download link found for
  // document: <id>", "Document not found: <id>"). A log line takes the
  // failure's status, code and kind (`errorFacts`), never its message.
  test('Given iFinder offers no original of the document, when the files content route is opened, then 500 and no log line holds the id', async () => {
    mode.link = 'noaccess';
    const res = await request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}/content`);
    expect(res.status).toBe(500);
    expect(records.some(entry => entry.level === 'error')).toBe(true);
    expect(where(DOC).logs).toEqual([]);
  });

  test.each([
    ['finds nothing', 'empty', 404],
    ['answers 500', 500, 500]
  ])(
    'Given iFinder %s for the details, when the files details route is opened, then no log line holds the id',
    async (_label, how, status) => {
      mode.metadata = how;
      const res = await request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}`);
      expect(res.status).toBe(status);
      expect(where(DOC).logs).toEqual([]);
    }
  );

  test.each([
    ['refuses it (403)', 403],
    ['does not find it (404)', 404],
    ['fails (500)', 500]
  ])(
    'Given iFinder %s, when its text is read through the files route, an item read and the chat tool, then no log line holds the id',
    async (_label, status) => {
      mode.docs = status;
      await run('files text', () =>
        request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}/content?format=text`)
      );
      const project = await projectWith([linkedDocument]);
      await run('item read', () =>
        getItemText(project, project.items[0], { user: ADA, chatId: CHAT })
      );
      await run('tool content', () =>
        iFinderTool.getContent({ documentId: DOC, chatId: CHAT, user: ADA })
      );
      expect(records.length).toBeGreaterThan(0);
      expect(where(DOC).logs).toEqual([]);
    }
  );

  // Until S6c the picker metadata lookup was checked here; the files details
  // route and the batch add of the iFinder browser are the lookups that remain.
  test('Given the files details route looks up a document iFinder does not find, then 404, so the error middleware does not log it as a failure', async () => {
    mode.metadata = 'empty';
    const res = await request(filesApp(ADA)).get(`/api/integrations/ifinder/files/${DOC}`);
    expect(res.status).toBe(404);
    expect(where(DOC).logs).toEqual([]);
  });

  test('Given the batch add asks for a document iFinder does not find, then it is skipped and no log line holds the id', async () => {
    mode.metadata = 'empty';
    const created = await h.drive(route.create, { user: ADA, method: 'POST', body: { name: 'P' } });
    const res = await h.drive(route.addItem, {
      user: ADA,
      method: 'POST',
      params: { projectId: created.body.id },
      body: { items: [{ kind: 'ifinder-document', ref: { documentId: DOC } }] }
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.skipped).toEqual([{ documentId: DOC, code: 'NOT_FOUND' }]);
    expect(where(DOC).logs).toEqual([]);
  });
});

describe('Given a sentinel document id, when an iFinder document item is added, then no audit entry holds the id (plan 4.8)', () => {
  test('the item is added', async () => {
    const created = await h.drive(route.create, { user: ADA, method: 'POST', body: { name: 'P' } });
    const added = await h.drive(route.addItem, {
      user: ADA,
      method: 'POST',
      params: { projectId: created.body.id },
      body: { kind: 'ifinder-document', ref: { documentId: DOC } }
    });
    expect(added.statusCode).toBeLessThan(300);
    expect(audits.length).toBeGreaterThan(0);
  });

  // An `ifinder-document` item without a name is named after its id
  // (`linkKinds.js`, `describe: ref => ({ name: ref.documentId })`);
  // `auditItemName` names it by its kind instead.
  test('the audit summary does not hold the document id', async () => {
    const created = await h.drive(route.create, { user: ADA, method: 'POST', body: { name: 'P' } });
    const added = await h.drive(route.addItem, {
      user: ADA,
      method: 'POST',
      params: { projectId: created.body.id },
      body: { kind: 'ifinder-document', ref: { documentId: DOC } }
    });
    expect(added.statusCode).toBeLessThan(300);
    expect(where(DOC).audits).toEqual([]);
  });
});
