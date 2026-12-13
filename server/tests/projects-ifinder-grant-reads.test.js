// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder grant beyond the cases of `projects-ifinder-grant.test.js`
 * (slice S1a of the iFinder project browser, controls C1 and C2, decision O5):
 *
 *   - the grant refusal of the iFinder browser (E1, E2, E3; the project pickers
 *     until S6c) is an RFC 9457 problem (`application/problem+json`, 403,
 *     `INTEGRATION_NOT_GRANTED`) through real express and the global error
 *     handler, for every route;
 *   - the admin project routes refuse an admin whose groups do not grant iFinder
 *     for each `ifinder-*` kind, before any iFinder call;
 *   - changing the reference of a stored iFinder item, reading its text through
 *     `GET …/items/:itemId/text`, and adding to a smart collection all check the
 *     grant before any iFinder call;
 *   - a member without the grant who reads a shared project is not told the
 *     names of its iFinder items: not in `unavailable`, not in `knowledge_list`
 *     (`LocalKnowledgeProvider.list`), not in the `<projects>` block of the
 *     system prompt (`KnowledgeScopePlanner`).
 *
 * Every outgoing iFinder request is recorded by the fake iFinder of the tier
 * harness, so "no iFinder call" is checked, not assumed.
 *
 * The S1a fix round fixed the defects these tests found first (the
 * smart-collection read, the provider listing, the `<projects>` block); every
 * test here is strict.
 */
import express from 'express';
import request from 'supertest';

const { createHarness, captureRoutes, collectionId } =
  await import('./helpers/ifinderTierHarness.js');

const user = (name, groups, extra = {}) => ({
  id: `user-${name}`,
  name,
  email: `${name}@example.com`,
  groups,
  ...extra
});
const ADA = user('ada', ['authenticated']);
const NONE = user('none', ['noifinder']);
/** A full admin whose groups do not grant iFinder. */
const ADMIN_NONE = user('adminnone', ['adminsnoifinder'], { isAdmin: true, isContentAdmin: true });
/** A full admin whose groups grant iFinder. */
const ADMIN = user('admin', ['adminsifinder'], { isAdmin: true, isContentAdmin: true });

const h = await createHarness({ users: [ADA, NONE, ADMIN_NONE, ADMIN] });
const { ifinder, drive } = h;
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { getProjectService } = await import('../services/projects/ProjectService.js');
const { providerFor } = await import('../services/knowledge/registry.js');
const { resetIFinderTier } = await import('../services/projects/ifinder/IFinderTier.js');
const { planKnowledgeScope, renderProjectsBlock } =
  await import('../services/knowledge/KnowledgeScopePlanner.js');
const { default: registerAdminProjectsRoutes } = await import('../routes/admin/projects.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: browserRouter } = await import('../routes/integrations/ifinderBrowser.js');

{
  const groups = h.configCache.getGroups();
  const current = groups?.data?.groups || groups?.groups || {};
  const adminGroup = (id, integrations) => ({
    id,
    name: id,
    permissions: {
      apps: ['*'],
      adminAccess: true,
      projects: true,
      projectSharing: true,
      integrations
    }
  });
  h.configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        ...current,
        adminsnoifinder: adminGroup('adminsnoifinder', ['ihub']),
        adminsifinder: adminGroup('adminsifinder', ['*'])
      }
    })
  );
}

const securityEvents = [];
const noop = () => {};
initializeMetrics({
  getMeter: () => ({
    createCounter: name => ({
      add: (value, labels) => {
        if (name === 'ihub.security.events') securityEvents.push([value, labels]);
      }
    }),
    createHistogram: () => ({ record: noop }),
    createUpDownCounter: () => ({ add: noop }),
    createObservableGauge: () => ({ addCallback: noop })
  })
});
const refusals = () =>
  securityEvents.filter(([, labels]) => labels['security.event'] === 'integration_not_granted');

const route = {
  create: h.handlersFor('post', '/api/projects'),
  get: h.handlersFor('get', '/api/projects/:projectId'),
  addItem: h.handlersFor('post', '/api/projects/:projectId/items'),
  patchItem: h.handlersFor('patch', '/api/projects/:projectId/items/:itemId'),
  itemText: h.handlersFor('get', '/api/projects/:projectId/items/:itemId/text'),
  addCollection: h.handlersFor('post', '/api/projects/_collections')
};
const admin = captureRoutes(registerAdminProjectsRoutes);
const adminRoute = (method, suffix) =>
  admin.routes.find(entry => entry.method === method && entry.routePath.endsWith(suffix)).handlers;
const adminRoutes = {
  create: adminRoute('post', '/api/admin/projects'),
  addItem: adminRoute('post', '/api/admin/projects/:id/items')
};

const ITEMS = [
  { kind: 'ifinder-document', ref: { documentId: 'doc-a' } },
  { kind: 'ifinder-query', ref: { query: 'lease' } }
];

function storedItem(id, kind, ref, name) {
  return {
    id,
    kind,
    name,
    ref,
    storage: 'link',
    pinned: false,
    status: 'ready',
    error: null,
    provenance: { origin: 'linked', by: { id: ADA.id, name: ADA.name }, at: '2026-12-03' }
  };
}

const SECRET_TITLE = 'Abmahnung Mueller 2026';
const SECRET_QUERY = 'secret merger zq7';

/** A project of Ada's, shared with NONE, holding one document and one saved search. */
async function sharedProject() {
  const created = await drive(route.create, {
    user: ADA,
    method: 'POST',
    body: { name: 'Shared' }
  });
  expect(created.statusCode).toBe(201);
  const repository = getProjectRepository();
  await repository.mutate(created.body.id, p => ({
    ...p,
    items: [
      storedItem('itm_doc', 'ifinder-document', { documentId: 'doc-a' }, SECRET_TITLE),
      storedItem('itm_query', 'ifinder-query', { query: SECRET_QUERY }, SECRET_QUERY)
    ]
  }));
  await repository.setMembers(created.body.id, [{ type: 'user', id: NONE.id, role: 'user' }], {
    actor: ADA
  });
  return repository.get(created.body.id);
}

async function clearProjects() {
  const repository = getProjectRepository();
  for (const owner of [ADA, NONE, ADMIN, ADMIN_NONE]) {
    for (const project of await repository.listOwned(owner.id)) {
      await getProjectService().deleteProject(project.id);
    }
  }
}

afterAll(() => h.close());
beforeEach(async () => {
  h.reset();
  await clearProjects();
  ifinder.addDocument('doc-a', { title: SECRET_TITLE, content: 'lease terms' });
  ifinder.reset();
  securityEvents.length = 0;
});

// The project pickers (`/api/projects/pickers/ifinder/*`) are gone (S6c); the iFinder browser's
// routes, which replace them, pass the same gate.
describe('Given a user whose groups lack the iFinder grant, when they call a route of the iFinder browser through express, then the answer is an RFC 9457 problem with 403 `INTEGRATION_NOT_GRANTED`', () => {
  function app(caller) {
    const server = express();
    server.use(express.json());
    server.use((req, _res, next) => {
      req.user = { ...caller, groups: [...caller.groups] };
      next();
    });
    server.use('/api/integrations/ifinder', browserRouter);
    server.use(errorHandler);
    return server;
  }
  /** One call of the browser, as supertest builds it. */
  const call = (caller, [method, url, body]) =>
    method === 'POST' ? request(app(caller)).post(url).send(body) : request(app(caller)).get(url);

  test.each([
    ['GET', '/api/integrations/ifinder/profiles', null],
    // The configured default of the tier harness.
    ['GET', '/api/integrations/ifinder/profiles/searchprofile-standard', null],
    ['POST', '/api/integrations/ifinder/documents/_search', { q: 'lease' }]
  ])('%s %s', async (method, url, body) => {
    const res = await call(NONE, [method, url, body]);
    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 403, code: 'INTEGRATION_NOT_GRANTED' });
    expect(typeof res.body.title).toBe('string');
    expect(typeof res.body.detail).toBe('string');
    expect(res.body).not.toHaveProperty('success');
    expect(ifinder.requests).toEqual([]);
  });

  test('a granted user passes the same gate', async () => {
    const res = await call(ADA, [
      'POST',
      '/api/integrations/ifinder/documents/_search',
      { q: 'lease' }
    ]);
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.documentId)).toEqual(['doc-a']);
  });
});

describe('Given an admin whose groups lack the iFinder grant, when they add an `ifinder-*` item to an admin project, then 403 `INTEGRATION_NOT_GRANTED` and no iFinder call', () => {
  async function adminProject(owner, id) {
    const created = await drive(adminRoutes.create, {
      user: owner,
      method: 'POST',
      body: { id, name: { en: id }, enabled: true }
    });
    expect(created.statusCode).toBe(201);
    ifinder.reset();
  }

  test.each(ITEMS.map(body => [body.kind, body]))('%s is refused', async (_kind, body) => {
    await adminProject(ADMIN_NONE, `grant-${body.kind}`);
    const res = await drive(adminRoutes.addItem, {
      user: ADMIN_NONE,
      method: 'POST',
      params: { id: `grant-${body.kind}` },
      body
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_NOT_GRANTED');
    expect(ifinder.requests).toEqual([]);
    expect(refusals()).toEqual([[1, { 'security.event': 'integration_not_granted' }]]);
  });

  test.each(ITEMS.map(body => [body.kind, body]))(
    '%s is added by an admin whose groups grant iFinder',
    async (_kind, body) => {
      await adminProject(ADMIN, `granted-${body.kind}`);
      const res = await drive(adminRoutes.addItem, {
        user: ADMIN,
        method: 'POST',
        params: { id: `granted-${body.kind}` },
        body
      });
      expect(res.statusCode).toBeLessThan(300);
      expect(refusals()).toEqual([]);
    }
  );

  test('an admin project created with iFinder items by an admin without the grant is refused', async () => {
    const res = await drive(adminRoutes.create, {
      user: ADMIN_NONE,
      method: 'POST',
      body: {
        id: 'grant-create',
        name: { en: 'With items' },
        enabled: true,
        items: [{ ...ITEMS[0], name: 'Doc' }]
      }
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_NOT_GRANTED');
    expect(ifinder.requests).toEqual([]);
  });
});

describe('Given a user whose grant was withdrawn, when they change or read a stored iFinder item, then the grant is checked before any iFinder call', () => {
  async function ownProjectWithItems(owner) {
    const created = await drive(route.create, {
      user: owner,
      method: 'POST',
      body: { name: 'Mine' }
    });
    await getProjectRepository().mutate(created.body.id, p => ({
      ...p,
      items: [
        storedItem('itm_doc', 'ifinder-document', { documentId: 'doc-a' }, 'Doc'),
        storedItem('itm_query', 'ifinder-query', { query: 'lease' }, 'Lease search')
      ]
    }));
    ifinder.reset();
    return created.body.id;
  }

  test.each([
    ['itm_doc', { ref: { documentId: 'doc-b' } }],
    ['itm_query', { ref: { query: 'other terms' } }]
  ])('changing the reference of %s answers 403 INTEGRATION_NOT_GRANTED', async (itemId, body) => {
    const projectId = await ownProjectWithItems(NONE);
    const res = await drive(route.patchItem, {
      user: NONE,
      method: 'PATCH',
      params: { projectId, itemId },
      body
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_NOT_GRANTED');
    expect(ifinder.requests).toEqual([]);
    const stored = await getProjectRepository().get(projectId);
    expect(stored.items.find(item => item.id === itemId).ref).not.toEqual(body.ref);
  });

  test.each(['itm_doc', 'itm_query'])(
    'reading the text of %s answers 403 without calling iFinder or naming the item',
    async itemId => {
      const project = await sharedProject();
      ifinder.reset();
      const res = await drive(route.itemText, {
        user: NONE,
        params: { projectId: project.id, itemId }
      });
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('SOURCE_FORBIDDEN');
      expect(JSON.stringify(res.body)).not.toMatch(new RegExp(`${SECRET_TITLE}|${SECRET_QUERY}`));
      expect(ifinder.requests).toEqual([]);
    }
  );
});

describe('Given a smart collection, when its owner has lost the iFinder grant, then adding a document is refused before any iFinder call', () => {
  test('adding a document answers 403 INTEGRATION_NOT_GRANTED, counted, with no search or write sent', async () => {
    h.collection(1, ADA.email);
    const stub = await drive(route.addCollection, {
      user: ADA,
      method: 'POST',
      body: { collectionId: collectionId(1) }
    });
    expect(stub.statusCode).toBeLessThan(300);
    ifinder.reset();
    const res = await drive(route.addItem, {
      user: { ...ADA, groups: ['noifinder'] },
      method: 'POST',
      params: { projectId: stub.body.id },
      body: { kind: 'ifinder-document', ref: { documentId: 'doc-a' } }
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_NOT_GRANTED');
    expect(ifinder.calls('search')).toEqual([]);
    expect(ifinder.requests.filter(entry => entry.method !== 'GET')).toEqual([]);
    expect(refusals().length).toBeGreaterThanOrEqual(1);
  });

  // Opening one's own smart-collection project reads the collection from
  // iFinder with the owner's token (`IFinderTier.loadCollectionProject`); the
  // grant is asked first (`mayUseIFinder`), so a user whose groups no longer
  // grant iFinder makes no iFinder call through the project page or the chat
  // scope (O5 default: reads check the grant too).
  test('opening the project makes no iFinder call', async () => {
    h.collection(1, ADA.email);
    const stub = await drive(route.addCollection, {
      user: ADA,
      method: 'POST',
      body: { collectionId: collectionId(1) }
    });
    expect(stub.statusCode).toBeLessThan(300);
    // Past the tier's cache of the collection, as on the next day.
    resetIFinderTier();
    ifinder.reset();
    const opened = await drive(route.get, {
      user: { ...ADA, groups: ['noifinder'] },
      params: { projectId: stub.body.id }
    });
    expect(opened.statusCode).toBe(200);
    expect(ifinder.requests).toEqual([]);
  });
});

describe('Given a member without the iFinder grant, when they read a shared project with iFinder items, then no iFinder call is made and the items are unavailable and unnamed', () => {
  test('the knowledge provider lists them as unavailable without their names (`unavailable`)', async () => {
    const shared = await sharedProject();
    ifinder.reset();
    const { texts, unavailable } = await providerFor(shared).texts(shared, {
      user: NONE,
      chatId: 'chat-none',
      language: 'en'
    });
    expect(texts).toEqual([]);
    expect(unavailable.map(entry => entry.document).sort()).toEqual(['itm_doc', 'itm_query']);
    expect(JSON.stringify(unavailable)).not.toMatch(
      new RegExp(`${SECRET_TITLE}|${SECRET_QUERY}|doc-a`)
    );
    expect(ifinder.requests).toEqual([]);
  });

  // `LocalKnowledgeProvider.list` lists an iFinder item of a reader without the
  // grant by its id and kind only (`withheldDocOf`), and `knowledge_list` passes
  // that on. Names of unreadable items in general are S9a (K4); S1a's acceptance
  // says the ungranted member's iFinder item is "unnamed".
  test('`knowledge_list` (the provider listing) does not name them', async () => {
    const shared = await sharedProject();
    ifinder.reset();
    const { items } = await providerFor(shared).list(shared, { user: NONE });
    expect(items.map(item => item.id).sort()).toEqual(['itm_doc', 'itm_query']);
    expect(ifinder.requests).toEqual([]);
    expect(JSON.stringify(items)).not.toMatch(new RegExp(`${SECRET_TITLE}|${SECRET_QUERY}`));
  });

  // The project turns `searched` because its iFinder items are unavailable, and
  // `documentListLines` writes the `catalog` into the `<document-list>` of the
  // system prompt; the planner leaves an iFinder item of a reader without the
  // grant out of the catalog.
  test('the `<projects>` block of the system prompt does not name them', async () => {
    const shared = await sharedProject();
    ifinder.reset();
    const plan = await planKnowledgeScope([{ project: shared, mode: 'auto', origin: 'chat' }], {
      model: { contextWindow: 128000 },
      settings: {},
      ctx: { user: NONE, chatId: 'chat-none', language: 'en' }
    });
    const block = renderProjectsBlock(plan);
    expect(block).toContain('<projects>');
    expect(ifinder.requests).toEqual([]);
    expect(block).not.toMatch(new RegExp(`${SECRET_TITLE}|${SECRET_QUERY}`));
  });

  test('a granted member reads the same project from iFinder (the control case)', async () => {
    const shared = await sharedProject();
    await getProjectRepository().setMembers(
      shared.id,
      [
        { type: 'user', id: NONE.id, role: 'user' },
        { type: 'user', id: ADA.id, role: 'user' }
      ],
      { actor: ADA }
    );
    ifinder.reset();
    const { texts } = await providerFor(shared).texts(shared, {
      user: ADA,
      chatId: 'chat-ada',
      language: 'en',
      itemIds: ['itm_doc']
    });
    expect(texts.length).toBeGreaterThan(0);
    expect(ifinder.requests.length).toBeGreaterThan(0);
  });
});
