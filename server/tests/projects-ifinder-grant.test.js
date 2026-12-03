// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder grant on projects: the user's groups must grant the iFinder
 * integration (`permissions.integrations` holds `*`, the installation id
 * `ifinder` or the definition id `com.intrafind/ifinder`) to use the project
 * pickers, to add an `ifinder-*` item, and to read one (decision O5).
 *
 * Driven through the real route chains (tier harness) against a fake iFinder
 * that records every request, so "no iFinder call" is checked, not assumed.
 * A refusal is counted as the security event `integration_not_granted`, with
 * no label but the event.
 *
 * Slice S1a of the iFinder project browser (controls C1, C2).
 */
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from './helpers/ifinderTierHarness.js';

const user = (name, groups) => ({
  id: `user-${name}`,
  name,
  email: `${name}@example.com`,
  groups
});
/** Granted iFinder by `*` (the shipped groups grant it so). */
const ADA = user('ada', ['authenticated']);
/** Granted iFinder by the installation id only. */
const BYID = user('byid', ['ifinderbyid']);
/** Granted iFinder by the definition id only. */
const BYDEF = user('bydef', ['ifinderbydefinition']);
/** A project user whose groups do not grant iFinder. */
const NONE = user('none', ['noifinder']);

const h = await createHarness({ users: [ADA, BYID, BYDEF, NONE] });
const { ifinder, drive } = h;
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { getProjectService } = await import('../services/projects/ProjectService.js');
const { providerFor } = await import('../services/knowledge/registry.js');
const { getItemText } = await import('../services/knowledge/ItemTextService.js');

/** Security events counted, as `[value, labels]`. */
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

const route = {
  profiles: h.handlersFor('get', '/api/projects/pickers/ifinder/profiles'),
  search: h.handlersFor('get', '/api/projects/pickers/ifinder/search'),
  metadata: h.handlersFor('get', '/api/projects/pickers/ifinder/metadata'),
  create: h.handlersFor('post', '/api/projects'),
  addItem: h.handlersFor('post', '/api/projects/:projectId/items')
};

const PICKER_CALLS = [
  ['GET /api/projects/pickers/ifinder/profiles', route.profiles, {}],
  ['GET /api/projects/pickers/ifinder/search', route.search, { q: 'lease' }],
  ['GET /api/projects/pickers/ifinder/metadata', route.metadata, { documentId: 'doc-a' }]
];

const ITEMS = [
  { kind: 'ifinder-document', ref: { documentId: 'doc-a' } },
  { kind: 'ifinder-query', ref: { query: 'lease' } }
];

const refusals = () =>
  securityEvents.filter(([, labels]) => labels['security.event'] === 'integration_not_granted');

async function createProject(owner, name = 'Local') {
  const created = await drive(route.create, { user: owner, method: 'POST', body: { name } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.body));
  return created.body;
}

async function clearProjects() {
  const repository = getProjectRepository();
  for (const owner of [ADA, BYID, BYDEF, NONE]) {
    for (const project of await repository.listOwned(owner.id)) {
      await getProjectService().deleteProject(project.id);
    }
  }
}

after(() => h.close());
beforeEach(async () => {
  h.reset();
  await clearProjects();
  securityEvents.length = 0;
  ifinder.addDocument('doc-a', { title: 'Lease agreement', content: 'lease terms' });
});

describe('Given a user whose groups lack the iFinder grant, when they call any `/api/projects/pickers/ifinder/*` route or add an `ifinder-*` item, then 403 `INTEGRATION_NOT_GRANTED`; when they read a shared project with an iFinder item, then no iFinder call is made and the item counts as unavailable, unnamed', () => {
  for (const [name, handlers, query] of PICKER_CALLS) {
    it(`${name} answers 403 INTEGRATION_NOT_GRANTED without calling iFinder`, async () => {
      const res = await drive(handlers, { user: NONE, query });
      assert.equal(res.statusCode, 403, JSON.stringify(res.body));
      assert.equal(res.body.code, 'INTEGRATION_NOT_GRANTED');
      assert.deepEqual(ifinder.requests, []);
      assert.deepEqual(refusals(), [[1, { 'security.event': 'integration_not_granted' }]]);
    });
  }

  it('the picker refusal comes before the configured check, so it says nothing about the setup', async () => {
    h.setPlatform({ iFinder: {} });
    const refused = await drive(route.profiles, { user: NONE });
    assert.equal(refused.statusCode, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'INTEGRATION_NOT_GRANTED');
    const unconfigured = await drive(route.profiles, { user: ADA });
    assert.equal(unconfigured.statusCode, 404, JSON.stringify(unconfigured.body));
  });

  for (const body of ITEMS) {
    it(`adding an ${body.kind} item answers 403 INTEGRATION_NOT_GRANTED without calling iFinder`, async () => {
      const project = await createProject(NONE);
      ifinder.reset();
      const res = await drive(route.addItem, {
        user: NONE,
        method: 'POST',
        params: { projectId: project.id },
        body
      });
      assert.equal(res.statusCode, 403, JSON.stringify(res.body));
      assert.equal(res.body.code, 'INTEGRATION_NOT_GRANTED');
      assert.deepEqual(ifinder.requests, []);
      assert.equal(refusals().length, 1);
      const stored = await getProjectRepository().get(project.id);
      assert.deepEqual(stored.items || [], []);
    });
  }

  it('reading a shared project with iFinder items makes no iFinder call; the items are unavailable and unnamed', async () => {
    const project = await createProject(ADA, 'Shared');
    const item = (id, kind, ref, name) => ({
      id,
      kind,
      name,
      ref,
      storage: 'link',
      pinned: false,
      status: 'ready',
      error: null,
      provenance: { origin: 'linked', by: { id: ADA.id, name: ADA.name }, at: '2026-12-03' }
    });
    const repository = getProjectRepository();
    await repository.mutate(project.id, p => ({
      ...p,
      items: [
        item('itm_doc', 'ifinder-document', { documentId: 'doc-a' }, 'Lease agreement'),
        item('itm_query', 'ifinder-query', { query: 'secret merger' }, 'secret merger')
      ]
    }));
    await repository.setMembers(project.id, [{ type: 'user', id: NONE.id, role: 'user' }], {
      actor: ADA
    });
    const shared = await repository.get(project.id);
    ifinder.reset();

    const { texts, unavailable } = await providerFor(shared).texts(shared, {
      user: NONE,
      chatId: 'chat-none',
      language: 'en'
    });

    assert.deepEqual(texts, []);
    assert.deepEqual(
      unavailable.map(entry => [entry.document, entry.reason]),
      [
        ['itm_doc', 'SOURCE_FORBIDDEN'],
        ['itm_query', 'SOURCE_FORBIDDEN']
      ]
    );
    for (const entry of unavailable) {
      assert.equal(Object.hasOwn(entry, 'name'), false, 'the item is not named');
      assert.doesNotMatch(JSON.stringify(entry), /Lease agreement|secret merger|doc-a/);
    }
    assert.deepEqual(ifinder.requests, [], 'no iFinder call');
    // A read asks `mayUseIFinder`, which records nothing: a member without the
    // grant reads a shared project many times a turn, and each read is not a
    // request they were refused (security event `integration_not_granted` is
    // for the pickers and for writes).
    assert.deepEqual(refusals(), []);

    await assert.rejects(
      getItemText(shared, shared.items[0], { user: NONE }),
      error => error.code === 'SOURCE_FORBIDDEN' && error.unnamed === true
    );
    assert.deepEqual(ifinder.requests, []);
  });
});

describe('the grant keys', () => {
  for (const [key, reader] of [
    ['`*`', ADA],
    ['the installation id `ifinder`', BYID],
    ['the definition id `com.intrafind/ifinder`', BYDEF]
  ]) {
    it(`${key} opens the pickers and lets the user add iFinder items`, async () => {
      const profiles = await drive(route.profiles, { user: reader });
      assert.equal(profiles.statusCode, 200, JSON.stringify(profiles.body));
      const search = await drive(route.search, { user: reader, query: { q: 'lease' } });
      assert.equal(search.statusCode, 200, JSON.stringify(search.body));
      const metadata = await drive(route.metadata, {
        user: reader,
        query: { documentId: 'doc-a' }
      });
      assert.equal(metadata.statusCode, 200, JSON.stringify(metadata.body));

      const project = await createProject(reader);
      for (const body of ITEMS) {
        const added = await drive(route.addItem, {
          user: reader,
          method: 'POST',
          params: { projectId: project.id },
          body
        });
        assert.ok(added.statusCode < 300, `${body.kind}: ${JSON.stringify(added.body)}`);
      }
      assert.deepEqual(refusals(), []);
    });
  }
});
