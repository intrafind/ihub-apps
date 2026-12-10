// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The one iFinder document id rule (`utils/ifinderDocumentId.js`:
 * ≤ 1024 characters, none of whitespace, `"`, `\`, `(`, `)`, `|` or control
 * characters) at the routes, with the fake iFinder of the tier harness
 * recording every outgoing request (slice S1a of the iFinder project browser,
 * control C10, finding K10). `ifinder-document-id.test.js` covers the rule and
 * the service; this file drives the routes a client can call:
 *
 *   - `POST /api/projects/:projectId/items` (an `ifinder-document` reference,
 *     and the batch add `{ items }` of the iFinder browser),
 *   - the restore of the iFinder browser's search (E3,
 *     `POST /api/integrations/ifinder/documents/_search` with `documentIds`); until S6c
 *     the picker metadata lookup (`GET /api/projects/pickers/ifinder/metadata`) was here,
 *   - `GET /api/integrations/ifinder/files/:id` and `…/content`,
 *   - adding a document to a smart collection (the existence check).
 *
 * A refused id answers 400 and leaves the request log of the fake iFinder
 * empty; a real id (1000 characters, `/`, `:`, non-ASCII) is accepted.
 *
 * Also here: the "expand first" step of the stored `ifinder-query` reference
 * (plan 2.3 "Rollback", 4.6): `filters` and `sort` are accepted and stored, a
 * malformed filter is refused, and a search stored without them still reads.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';

const { createHarness, collectionId } = await import('./helpers/ifinderTierHarness.js');

const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });
const { ifinder, drive } = h;
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { getProjectService } = await import('../services/projects/ProjectService.js');
const { getItemText } = await import('../services/knowledge/ItemTextService.js');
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
afterAll(() => browser.close());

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

const route = {
  create: h.handlersFor('post', '/api/projects'),
  addItem: h.handlersFor('post', '/api/projects/:projectId/items'),
  getItem: h.handlersFor('get', '/api/projects/:projectId/items/:itemId'),
  patchItem: h.handlersFor('patch', '/api/projects/:projectId/items/:itemId'),
  addCollection: h.handlersFor('post', '/api/projects/_collections')
};

/** Ids that must never reach iFinder, as a client could send them. */
const HOSTILE = [
  ['the quote-breaking injection', 'a"||*:*||"b'],
  ['a quoted OR', 'doc" OR *:*'],
  ['a closing parenthesis and an OR', 'doc) OR (*'],
  ['a backslash escape', 'doc\\"'],
  ['a pipe', 'a||b'],
  ['a space', 'doc id'],
  ['a newline', 'doc\nid'],
  ['a NUL', 'doc\u0000id'],
  ['a unit separator', 'doc\u001fid'],
  ['an ideographic space', 'doc　id'],
  ['a dot segment', '..'],
  ['1025 characters', 'x'.repeat(1025)]
];

/** Ids as iFinder hands them out. */
const REAL = [
  ['1000 characters', 'd'.repeat(1000)],
  ['a prefixed id with a colon and slashes', 'sharepoint:sites/legal/doc-42'],
  ['letters outside ASCII', 'dokument-ü-straße-7'],
  ['a base64 hash', 'aGVsbG8vd29ybGQ+Zm9vPQ==']
];

function filesApp() {
  const app = express();
  app.use((req, _res, next) => {
    req.user = ADA;
    next();
  });
  app.use('/api/integrations', filesRoutes);
  app.use(errorHandler);
  return app;
}

async function newProject() {
  const created = await drive(route.create, { user: ADA, method: 'POST', body: { name: 'P' } });
  expect(created.statusCode).toBe(201);
  return created.body.id;
}

const addItem = (projectId, body) =>
  drive(route.addItem, { user: ADA, method: 'POST', params: { projectId }, body });

/** The batch add of the iFinder browser, one entry. */
const addBatch = (projectId, documentId) =>
  addItem(projectId, { items: [{ kind: 'ifinder-document', ref: { documentId } }] });

/** The restore of E3 (the body the client sends for a stored selection). */
const restore = documentIds =>
  post(
    browser.url,
    '/documents/_search',
    { q: '', documentIds, facets: false },
    { 'x-test-user': 'ada' }
  );

const originalRegistryGet = integrationRegistry.get;
afterAll(async () => {
  integrationRegistry.get = originalRegistryGet;
  await h.close();
});
beforeEach(async () => {
  h.reset();
  const repository = getProjectRepository();
  for (const project of await repository.listOwned(ADA.id)) {
    await getProjectService().deleteProject(project.id);
  }
  integrationRegistry.get = id =>
    id === IFINDER_DEFINITION.id ? { definition: IFINDER_DEFINITION } : null;
  registerConnector({ id: 'ifinder', actions: {}, files: ifinderFiles });
  for (const [, id] of REAL) ifinder.addDocument(id, { title: `Title of ${id.slice(0, 20)}` });
  ifinder.reset();
});

describe('Given a hostile document id, when a client sends it to any route that takes one, then 400 and no iFinder call', () => {
  test.each(HOSTILE)('%s as an `ifinder-document` reference', async (_label, id) => {
    const projectId = await newProject();
    ifinder.reset();
    const res = await addItem(projectId, { kind: 'ifinder-document', ref: { documentId: id } });
    expect(res.statusCode).toBe(400);
    expect(ifinder.requests).toEqual([]);
    const stored = await getProjectRepository().get(projectId);
    expect(stored.items || []).toEqual([]);
  });

  test.each(HOSTILE)('%s in a batch add', async (_label, id) => {
    const projectId = await newProject();
    ifinder.reset();
    const res = await addBatch(projectId, id);
    expect(res.statusCode).toBe(400);
    expect(res.body.errors.map(error => error.pointer)).toEqual(['/items/0/ref/documentId']);
    expect(ifinder.requests).toEqual([]);
    const stored = await getProjectRepository().get(projectId);
    expect(stored.items || []).toEqual([]);
  });

  // E3 reads the caller's profile list before it reads the body, so that read may happen; no
  // search is sent, and no request to iFinder holds the id.
  test.each(HOSTILE)('%s to the restore of the browser search', async (_label, id) => {
    const res = await restore([id]);
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toMatch(/^application\/problem\+json/);
    expect(ifinder.calls('search')).toEqual([]);
    expect(ifinder.requests.filter(entry => JSON.stringify(entry).includes(id))).toEqual([]);
  });

  test.each(HOSTILE)('%s to the files routes', async (_label, id) => {
    for (const suffix of ['', '/content']) {
      const res = await request(filesApp()).get(
        `/api/integrations/ifinder/files/${encodeURIComponent(id)}${suffix}`
      );
      expect(res.status).toBe(400);
      expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    }
    expect(ifinder.requests).toEqual([]);
  });

  test.each(HOSTILE)('%s when added to a smart collection', async (_label, id) => {
    h.collection(1, ADA.email);
    const stub = await drive(route.addCollection, {
      user: ADA,
      method: 'POST',
      body: { collectionId: collectionId(1) }
    });
    ifinder.reset();
    const res = await addItem(stub.body.id, {
      kind: 'ifinder-document',
      ref: { documentId: id }
    });
    expect(res.statusCode).toBe(400);
    expect(ifinder.calls('search')).toEqual([]);
    expect(ifinder.requests.filter(entry => entry.method !== 'GET')).toEqual([]);
  });

  test('the answer names the rule, not the id', async () => {
    const projectId = await newProject();
    const batch = await addBatch(projectId, 'a"||*:*||"b');
    expect(batch.statusCode).toBe(400);
    expect(JSON.stringify(batch.body)).not.toContain('*:*');
    const restored = await restore(['a"||*:*||"b']);
    expect(restored.status).toBe(400);
    expect(JSON.stringify(restored.body)).not.toContain('*:*');
  });
});

describe('Given a real document id, when it is added or looked up, then it reaches iFinder as one quoted term', () => {
  test.each(REAL)('%s is added as an `ifinder-document` item', async (_label, id) => {
    const projectId = await newProject();
    const res = await addItem(projectId, { kind: 'ifinder-document', ref: { documentId: id } });
    expect(res.statusCode).toBeLessThan(300);
    expect(res.body.ref.documentId).toBe(id);
  });

  test.each(REAL)('%s is looked up by the batch add', async (_label, id) => {
    const projectId = await newProject();
    ifinder.reset();
    const res = await addBatch(projectId, id);
    expect(res.statusCode).toBe(201);
    expect(res.body.added).toEqual([id]);
    const [search] = ifinder.calls('search');
    expect(search.body.query.query).toBe(`_id:"${id}"`);
  });

  test.each(REAL)('%s is served by the files details route', async (_label, id) => {
    const res = await request(filesApp()).get(
      `/api/integrations/ifinder/files/${encodeURIComponent(id)}`
    );
    expect(res.status).toBe(200);
    expect(res.body.title).toMatch(/^Title of /);
  });

  test('a short id is added to a smart collection the user can read it in (the control case)', async () => {
    ifinder.addDocument('doc-short', { title: 'Short' });
    h.collection(1, ADA.email);
    const stub = await drive(route.addCollection, {
      user: ADA,
      method: 'POST',
      body: { collectionId: collectionId(1) }
    });
    const res = await addItem(stub.body.id, {
      kind: 'ifinder-document',
      ref: { documentId: 'doc-short' }
    });
    expect(res.statusCode).toBeLessThan(300);
    expect(ifinder.documentIdsOf(collectionId(1))).toEqual(['doc-short']);
  });

  // The smart-collection writer's readability check and the tier's title
  // lookup follow the one iFinder id rule (plan 4.5, C10), not `isValidId`
  // (at most 100 characters, no `/`), which refused these real ids with
  // DOCUMENT_NOT_READABLE.
  test.each(REAL.slice(0, 2))(
    '%s is added to a smart collection the user can read it in',
    async (_label, id) => {
      h.collection(1, ADA.email);
      const stub = await drive(route.addCollection, {
        user: ADA,
        method: 'POST',
        body: { collectionId: collectionId(1) }
      });
      const res = await addItem(stub.body.id, {
        kind: 'ifinder-document',
        ref: { documentId: id }
      });
      expect(res.statusCode).toBeLessThan(300);
      expect(ifinder.documentIdsOf(collectionId(1))).toEqual([id]);
    }
  );
});

describe('Given an `ifinder-query` reference with `filters` and `sort`, when it is added, then it is accepted and stored (expand first)', () => {
  const FILTERS = [
    { facet: 'creators.keyword', values: ['Ada', 'Grace'] },
    { facet: 'mediaType', values: ['pdf'], exclude: true },
    { facet: 'navigationTree', node: ['Legal', 'Contracts'] },
    { facet: 'modificationDate', range: { from: '2025-01-01' } }
  ];

  test('filters of every shape and a sort are stored as sent and served back', async () => {
    const projectId = await newProject();
    const res = await addItem(projectId, {
      kind: 'ifinder-query',
      ref: { query: 'lease', filters: FILTERS, sort: '-modificationDate' }
    });
    expect(res.statusCode).toBeLessThan(300);
    const stored = await getProjectRepository().get(projectId);
    expect(stored.items[0].ref).toMatchObject({ filters: FILTERS, sort: '-modificationDate' });
    const read = await drive(route.getItem, {
      user: ADA,
      params: { projectId, itemId: stored.items[0].id }
    });
    expect(read.statusCode).toBe(200);
    expect(read.body.ref).toMatchObject({ filters: FILTERS, sort: '-modificationDate' });
  });

  test('a PATCH may add filters and a sort to a stored search', async () => {
    const projectId = await newProject();
    const added = await addItem(projectId, { kind: 'ifinder-query', ref: { query: 'lease' } });
    const res = await drive(route.patchItem, {
      user: ADA,
      method: 'PATCH',
      params: { projectId, itemId: added.body.id },
      body: { ref: { query: 'lease', filters: FILTERS.slice(0, 1), sort: 'relevance' } }
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.ref).toMatchObject({ filters: FILTERS.slice(0, 1), sort: 'relevance' });
  });

  test.each([
    ['an unknown member in a filter', [{ facet: 'a', values: ['x'], extra: true }]],
    ['a filter without values, node or range', [{ facet: 'a' }]],
    ['an empty value list', [{ facet: 'a', values: [] }]],
    ['a facet name that is not a field', [{ facet: 'a b', values: ['x'] }]],
    ['a facet name with query syntax', [{ facet: 'a:(*)', values: ['x'] }]],
    ['a folder level with U+001F', [{ facet: 'tree', node: ['A\u001fB'] }]],
    ['a range without either end', [{ facet: 'date', range: {} }]],
    ['a range that is not a day', [{ facet: 'date', range: { from: '2025-1-1' } }]],
    ['21 filters', Array.from({ length: 21 }, () => ({ facet: 'a', values: ['x'] }))],
    ['51 values', [{ facet: 'a', values: Array.from({ length: 51 }, (_, i) => `v${i}`) }]],
    ['a value of 501 characters', [{ facet: 'a', values: ['v'.repeat(501)] }]],
    ['a string instead of a list', 'creators.keyword:Ada']
  ])('%s is refused with 400 and nothing is stored', async (_label, filters) => {
    const projectId = await newProject();
    const res = await addItem(projectId, {
      kind: 'ifinder-query',
      ref: { query: 'lease', filters }
    });
    expect(res.statusCode).toBe(400);
    const stored = await getProjectRepository().get(projectId);
    expect(stored.items || []).toEqual([]);
  });

  test('an unknown sort is refused', async () => {
    const projectId = await newProject();
    const res = await addItem(projectId, {
      kind: 'ifinder-query',
      ref: { query: 'lease', sort: 'title' }
    });
    expect(res.statusCode).toBe(400);
  });

  test.each([
    ['without filters and sort (an older search)', { query: 'lease terms' }],
    [
      'with filters and sort (stored by a newer release)',
      {
        query: 'lease terms',
        // Since S7 the filters are compiled for the reader on every read
        // (C37): a facet of the profile (here the fallback set, as this
        // iFinder's profile has no facet configuration), not any field.
        filters: [{ facet: 'application.keyword', values: ['PDF'] }],
        sort: 'relevance'
      }
    ]
  ])('a search stored %s still reads', async (_label, ref) => {
    ifinder.addDocument('doc-lease', { title: 'Lease', content: 'lease terms apply' });
    const projectId = await newProject();
    const project = await getProjectRepository().mutate(projectId, p => ({
      ...p,
      items: [
        {
          id: 'itm_q',
          kind: 'ifinder-query',
          name: 'Search',
          ref,
          storage: 'link',
          pinned: false,
          status: 'ready',
          error: null,
          provenance: { origin: 'linked', by: { id: ADA.id, name: ADA.name }, at: '2026-12-03' }
        }
      ]
    }));
    const { text } = await getItemText(project, project.items[0], {
      user: ADA,
      chatId: 'chat-q',
      language: 'en'
    });
    expect(text).toContain('lease terms apply');
  });
});
