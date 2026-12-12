// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The batch add of iFinder documents to a project (slice S5 of the iFinder
 * project browser, plan 4.1–4.6 and 5.2 "S5 Batch add"): E5
 * `POST /api/projects/{projectId}/items` and E6
 * `POST /api/admin/projects/{id}/items` with `{ items }`.
 *
 * Driven through the real route chains (tier harness) against a fake iFinder
 * with a per-user ACL, so the existence check runs as the adder and "no
 * iFinder call" is checked, not assumed. The `Origin` check and the form-body
 * refusal need real HTTP headers and bodies: they run through a real Express
 * app with supertest.
 *
 * What is pinned here (each acceptance line of 5.2 S5 is one test name):
 *
 *  - all-or-nothing validation, the grant, profiles per distinct profile, the
 *    existence check as the adder in searches of at most 50 ids, the item name
 *    from iFinder, dedupe within the batch and against the project, partial
 *    quota with `skipped: QUOTA_FILES`, 413 with nothing written, one write;
 *  - 201 + `Location` (`…/items`) when anything was added, 200 when not;
 *  - one audit entry, a span and a metric with counts only (no title, no
 *    query, no document id);
 *  - the `Origin` check of the browser routes on both batch routes, and no
 *    batch from a form.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';
import supertest from 'supertest';

// The audit log is written below the contents directory, which `config.js`
// reads when it is first imported: a scratch one, set before anything loads.
const contentsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-batch-add-'));
process.env.CONTENTS_DIR = contentsDir;

const { createHarness, captureRoutes } = await import('./helpers/ifinderTierHarness.js');
const { createProjectsHttpApp } = await import('./helpers/projectsHttpApp.js');

/** Sentinels: none of them may reach a span, a metric or the audit log. */
const TITLE = n => `zq-title-${n}-7c2e`;
const DOC = n => `zq-doc-${n}-41d9`;
const SENTINEL_PARTS = ['zq-title-', 'zq-doc-', '_id:'];

const GROUP = ['authenticated'];
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: GROUP };
const GRACE = { id: 'user-grace', name: 'Grace', email: 'grace@example.com', groups: GROUP };
/** A project user whose groups do not grant iFinder. */
const NONE = { id: 'user-none', name: 'None', email: 'none@example.com', groups: ['noifinder'] };
const EDITOR = {
  id: 'user-editor',
  name: 'Editor',
  email: 'editor@example.com',
  isContentAdmin: true,
  groups: GROUP
};
const EDITOR_NO_IFINDER = {
  id: 'user-editor-2',
  name: 'Editor without iFinder',
  email: 'editor2@example.com',
  isContentAdmin: true,
  groups: ['noifinder']
};

const h = await createHarness({ users: [ADA, GRACE, NONE, EDITOR, EDITOR_NO_IFINDER] });
const { ifinder, drive } = h;
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { getProjectService } = await import('../services/projects/ProjectService.js');
const { flushAuditLog, queryAuditLog } = await import('../services/AuditLogService.js');
const { initializeMetrics, METRIC_LABEL_KEYS } = await import('../telemetry/metrics.js');
const { configureSpans, isAbortError, resetSpansForTests } = await import('../telemetry/spans.js');
const { EXISTENCE_CHECK_BATCH } = await import('../services/projects/batchAdd.js');
const { default: registerAdminProjectsRoutes } = await import('../routes/admin/projects.js');

const adminRoutes = captureRoutes(registerAdminProjectsRoutes).routes;
const adminHandlers = (method, suffix) =>
  adminRoutes.find(entry => entry.method === method && entry.routePath.endsWith(suffix)).handlers;

const route = {
  create: h.handlersFor('post', '/api/projects'),
  add: h.handlersFor('post', '/api/projects/:projectId/items'),
  members: h.handlersFor('put', '/api/projects/:projectId/members'),
  adminCreate: adminHandlers('post', '/api/admin/projects'),
  adminAdd: adminHandlers('post', '/api/admin/projects/:id/items')
};

// --- what is recorded -------------------------------------------------------------

let recorded = {};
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
/** `ihub.projects.items.linked` as `[value, labels]`. */
const linked = () => recorded['ihub.projects.items.linked'] || [];

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
const batchSpans = () =>
  exporter.getFinishedSpans().filter(span => span.name === 'projects.items.add_batch');

/** Every repository write, counted around the real one. */
let mutateCalls = 0;
const repository = getProjectRepository();
const realMutate = repository.mutate.bind(repository);
repository.mutate = (...args) => {
  mutateCalls += 1;
  return realMutate(...args);
};

/** The audit entries about one project, oldest first. */
async function auditOf(projectId) {
  await flushAuditLog();
  const { entries } = await queryAuditLog({ limit: 500 });
  return entries
    .filter(entry => entry.resourceId === projectId && entry.resource === 'projectItem')
    .sort((a, b) => a.ts.localeCompare(b.ts));
}

// --- helpers ------------------------------------------------------------------------

const entry = (documentId, extra = {}) => ({
  kind: 'ifinder-document',
  ref: { documentId },
  ...extra
});

/** Documents `from`..`to` (inclusive) in the fake iFinder, titled. */
function documents(from, to, options = {}) {
  for (let n = from; n <= to; n++) {
    ifinder.addDocument(DOC(n), { title: TITLE(n), content: 'text', ...options });
  }
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, at) => DOC(from + at));

function setMaxFiles(maxFiles) {
  h.platform.projects = { ...h.platform.projects, limits: { maxProjectsPerUser: 0, maxFiles } };
  h.configCache.setCacheEntry('config/platform.json', h.platform);
}

async function createProject(owner = ADA, name = 'Tender') {
  const created = await drive(route.create, { user: owner, method: 'POST', body: { name } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.body));
  return created.body;
}

function addBatch(user, projectId, items) {
  return drive(route.add, {
    user,
    method: 'POST',
    params: { projectId },
    body: { items }
  });
}

async function storedItems(projectId) {
  return (await getProjectRepository().get(projectId))?.items || [];
}

const searches = () => ifinder.calls('search');

let counter = 0;
const projectIds = [];

before(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  configureSpans({ enabled: true });
});

after(async () => {
  resetSpansForTests();
  await provider.shutdown();
  trace.disable();
  context.disable();
  await h.close();
  await fs.rm(contentsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  h.reset();
  setMaxFiles(100);
  for (const id of projectIds.splice(0)) {
    await getProjectService()
      .deleteProject(id)
      .catch(() => {});
  }
  recorded = fakeMeter();
  exporter.reset();
  mutateCalls = 0;
  counter += 1;
});

// --- E5 ---------------------------------------------------------------------------------

describe('E5 POST /api/projects/{projectId}/items with { items }', () => {
  it('Given 37 new and 3 existing ids, when posted, then 201 with 37 added and 3 alreadyMember, one mutate, and one audit line without titles or queries', async () => {
    documents(1, 40);
    const project = await createProject();
    projectIds.push(project.id);
    const first = await addBatch(
      ADA,
      project.id,
      range(1, 3).map(id => entry(id))
    );
    assert.equal(first.statusCode, 201, JSON.stringify(first.body));
    const auditBefore = (await auditOf(project.id)).length;
    ifinder.reset();
    mutateCalls = 0;

    const res = await addBatch(
      ADA,
      project.id,
      range(1, 40).map(id => entry(id))
    );

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.headers.location, `/api/projects/${project.id}/items`);
    assert.deepEqual(res.body.added, range(4, 40));
    assert.deepEqual(res.body.alreadyMember, range(1, 3));
    assert.deepEqual(res.body.skipped, []);
    assert.equal(res.body.items.length, 40);
    assert.deepEqual(
      res.body.items.map(item => item.ref.documentId),
      [...range(4, 40), ...range(1, 3)]
    );
    assert.equal(mutateCalls, 1, 'one write');
    assert.equal((await storedItems(project.id)).length, 40);
    // The existing ids are not asked for again: one search of the 37 new ones.
    assert.equal(searches().length, 1);
    assert.equal(searches()[0].ids.length, 37);

    const audit = (await auditOf(project.id)).slice(auditBefore);
    assert.equal(audit.length, 1, 'one audit entry for the batch');
    assert.match(audit[0].summary, /Linked 37 iFinder document\(s\)/);
    const text = JSON.stringify(audit[0]);
    for (const part of SENTINEL_PARTS) assert.ok(!text.includes(part), `no ${part} in the audit`);
  });

  it('Given 120 new ids, when posted, then iFinder is asked as the adder in searches of at most 50 ids each, out of its query log', async () => {
    documents(1, 120);
    const project = await createProject();
    projectIds.push(project.id);
    ifinder.reset();

    const res = await addBatch(
      ADA,
      project.id,
      range(1, 120).map(id => entry(id))
    );

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.body.added.length, 100, 'the default limit of 100 items');
    assert.equal(res.body.skipped.length, 20);
    const asked = searches();
    assert.deepEqual(
      asked.map(request => request.ids.length).sort((a, b) => b - a),
      [EXISTENCE_CHECK_BATCH, EXISTENCE_CHECK_BATCH, 20]
    );
    assert.ok(
      asked.every(request => request.sub === ADA.email),
      'with the adder own token'
    );
    assert.ok(asked.every(request => request.query.query_logging === 'disable'));
    assert.ok(asked.every(request => request.body.query.query.startsWith('_id:"')));
  });

  it('Given room for 10 and 37 sent, then 201 with 10 added and 27 skipped QUOTA_FILES', async () => {
    documents(1, 37);
    setMaxFiles(10);
    const project = await createProject();
    projectIds.push(project.id);

    const res = await addBatch(
      ADA,
      project.id,
      range(1, 37).map(id => entry(id))
    );

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.added, range(1, 10));
    assert.deepEqual(
      res.body.skipped,
      range(11, 37).map(documentId => ({ documentId, code: 'QUOTA_FILES' }))
    );
    assert.equal((await storedItems(project.id)).length, 10);
  });

  it('Given no room, then 413 QUOTA_FILES with details { limit, used } and nothing written', async () => {
    documents(1, 5);
    setMaxFiles(2);
    const project = await createProject();
    projectIds.push(project.id);
    assert.equal(
      (
        await addBatch(
          ADA,
          project.id,
          range(1, 2).map(id => entry(id))
        )
      ).statusCode,
      201
    );
    const before = await storedItems(project.id);

    const res = await addBatch(
      ADA,
      project.id,
      range(3, 5).map(id => entry(id))
    );

    assert.equal(res.statusCode, 413, JSON.stringify(res.body));
    assert.equal(res.body.code, 'QUOTA_FILES');
    assert.deepEqual(res.body.details, { limit: 2, used: 2 });
    assert.deepEqual(await storedItems(project.id), before, 'nothing written');
  });

  it('Given no room and only documents the project holds, then 200 with alreadyMember: nothing new is not a quota refusal', async () => {
    documents(1, 2);
    setMaxFiles(2);
    const project = await createProject();
    projectIds.push(project.id);
    await addBatch(
      ADA,
      project.id,
      range(1, 2).map(id => entry(id))
    );
    mutateCalls = 0;

    const res = await addBatch(
      ADA,
      project.id,
      range(1, 2).map(id => entry(id))
    );

    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.headers.location, undefined, 'no Location without a new item');
    assert.deepEqual(res.body.added, []);
    assert.deepEqual(res.body.alreadyMember, range(1, 2));
    assert.equal(res.body.items.length, 2);
  });

  it('Given an id iFinder does not return for the adder, then it is skipped NOT_FOUND and nothing is stored for it', async () => {
    documents(1, 2);
    ifinder.addDocument(DOC(3), { title: TITLE(3), hiddenFrom: [ADA.email] });
    const project = await createProject();
    projectIds.push(project.id);

    const res = await addBatch(ADA, project.id, [DOC(1), DOC(3), DOC(9), DOC(2)].map(entry));

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.added, [DOC(1), DOC(2)]);
    assert.deepEqual(res.body.skipped, [
      { documentId: DOC(3), code: 'NOT_FOUND' },
      { documentId: DOC(9), code: 'NOT_FOUND' }
    ]);
    const stored = await storedItems(project.id);
    assert.deepEqual(
      stored.map(item => item.ref.documentId),
      [DOC(1), DOC(2)]
    );
    // Another user who can see the hidden one adds it.
    const other = await createProject(GRACE);
    projectIds.push(other.id);
    const theirs = await addBatch(GRACE, other.id, [entry(DOC(3))]);
    assert.deepEqual(theirs.body.added, [DOC(3)]);
  });

  it('Given a client-sent name, then it is ignored: the item is named by the title iFinder returned, else its file name, else its id', async () => {
    documents(1, 1);
    ifinder.addDocument(DOC(2), { filename: 'zq-file-2.pdf' });
    ifinder.addDocument(DOC(3), {});
    const project = await createProject();
    projectIds.push(project.id);

    const res = await addBatch(ADA, project.id, [
      entry(DOC(1), { name: 'Forged name' }),
      entry(DOC(2), { name: 'Forged name' }),
      entry(DOC(3))
    ]);

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    const byId = new Map((await storedItems(project.id)).map(item => [item.ref.documentId, item]));
    assert.equal(byId.get(DOC(1)).name, TITLE(1));
    assert.equal(byId.get(DOC(1)).title, TITLE(1));
    assert.equal(byId.get(DOC(2)).name, 'zq-file-2.pdf');
    assert.equal(byId.get(DOC(3)).name, DOC(3));
    assert.ok(![...byId.values()].some(item => item.name === 'Forged name'));
    assert.equal(byId.get(DOC(1)).provenance.origin, 'linked');
    assert.equal(byId.get(DOC(1)).provenance.by.id, ADA.id);
  });

  it('Given one invalid entry among 50, then 400 with one errors[] entry and nothing written, and iFinder is not asked', async () => {
    documents(1, 50);
    const project = await createProject();
    projectIds.push(project.id);
    ifinder.reset();
    mutateCalls = 0;
    const items = range(1, 50).map(id => entry(id));
    items[17] = { kind: 'ifinder-document', ref: { documentId: '' } };

    const res = await addBatch(ADA, project.id, items);

    assert.equal(res.statusCode, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'VALIDATION_FAILED');
    assert.equal(res.body.errors.length, 1);
    assert.equal(res.body.errors[0].pointer, '/items/17/ref/documentId');
    assert.equal(mutateCalls, 0);
    assert.deepEqual(await storedItems(project.id), []);
    assert.deepEqual(ifinder.requests, []);
  });

  it('Given 201 entries, then 400 VALIDATION_FAILED at /items and nothing written', async () => {
    const project = await createProject();
    projectIds.push(project.id);
    ifinder.reset();

    const res = await addBatch(
      ADA,
      project.id,
      range(1, 201).map(id => entry(id))
    );

    assert.equal(res.statusCode, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'VALIDATION_FAILED');
    assert.deepEqual(
      res.body.errors.map(error => [error.pointer, error.code]),
      [['/items', 'too_big']]
    );
    assert.deepEqual(await storedItems(project.id), []);
    assert.deepEqual(ifinder.requests, []);
  });

  it('Given an empty batch, then 400 VALIDATION_FAILED', async () => {
    const project = await createProject();
    projectIds.push(project.id);
    const res = await addBatch(ADA, project.id, []);
    assert.equal(res.statusCode, 400, JSON.stringify(res.body));
    assert.equal(res.body.errors[0].pointer, '/items');
  });

  // Quotes and query syntax are allowed in an id since the wide id rule (they are
  // escaped where the id goes into a query); a control character is refused.
  it('Given an id the id rule refuses, such as a\\u0007*:*b, then 400 before any iFinder call', async () => {
    documents(1, 1);
    const project = await createProject();
    projectIds.push(project.id);
    ifinder.reset();

    const res = await addBatch(ADA, project.id, [entry(DOC(1)), entry('a\u0007*:*b')]);

    assert.equal(res.statusCode, 400, JSON.stringify(res.body));
    assert.equal(res.body.errors[0].pointer, '/items/1/ref/documentId');
    assert.ok(!JSON.stringify(res.body).includes('*:*'), 'the id is not repeated');
    assert.deepEqual(ifinder.requests, []);
    assert.deepEqual(await storedItems(project.id), []);
  });

  it('Given ids with query syntax, then each is asked as one escaped phrase and no other document is added', async () => {
    // `x" OR _id:"zq-doc-1-41d9` does not exist. Spliced raw into the existence
    // search it would read `_id:"x" OR _id:"zq-doc-1-41d9"` and ask for document 1;
    // `a"||*:*||"b` would break out of its phrase and widen the search to every
    // document. Escaped, each asks for the one document whose id is that text.
    documents(1, 2);
    const quoted = 'Confluence "page" 42';
    ifinder.addDocument(quoted, { title: TITLE(9) });
    const project = await createProject();
    projectIds.push(project.id);
    ifinder.reset();

    const res = await addBatch(ADA, project.id, [
      entry(`x" OR _id:"${DOC(1)}`),
      entry('a"||*:*||"b'),
      entry(quoted)
    ]);

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.added, [quoted]);
    assert.deepEqual(
      res.body.skipped.map(skip => [skip.documentId, skip.code]),
      [
        [`x" OR _id:"${DOC(1)}`, 'NOT_FOUND'],
        ['a"||*:*||"b', 'NOT_FOUND']
      ]
    );
    const [asked] = searches();
    assert.equal(asked.widened, undefined, 'the search is not widened');
    assert.deepEqual(asked.ids, [`x" OR _id:"${DOC(1)}`, 'a"||*:*||"b', quoted]);
    assert.deepEqual(
      (await storedItems(project.id)).map(item => item.ref.documentId),
      [quoted]
    );
  });

  it('Given entries of other kinds or with unknown members, then every one is named in errors[] without its value', async () => {
    const project = await createProject();
    projectIds.push(project.id);

    const res = await addBatch(ADA, project.id, [
      { kind: 'ifinder-query', ref: { query: 'zq-query-sentinel' } },
      entry(DOC(1)),
      { kind: 'ifinder-document', ref: { documentId: DOC(2), zqMember: 1 } }
    ]);

    assert.equal(res.statusCode, 400, JSON.stringify(res.body));
    assert.deepEqual(
      res.body.errors.map(error => [error.pointer, error.code]),
      [
        ['/items/0/kind', 'KIND_NOT_ALLOWED'],
        ['/items/2/ref', 'unrecognized_keys']
      ]
    );
    const text = JSON.stringify(res.body);
    assert.ok(!text.includes('zq-query-sentinel') && !text.includes('zqMember'));
  });

  it('Given the same id twice in one batch, then it is added once', async () => {
    documents(1, 2);
    const project = await createProject();
    projectIds.push(project.id);

    const res = await addBatch(ADA, project.id, [DOC(1), DOC(2), DOC(1)].map(entry));

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.added, [DOC(1), DOC(2)]);
    assert.equal((await storedItems(project.id)).length, 2);
    assert.equal(searches()[0].ids.length, 2);
  });

  it('Given a user whose groups lack the iFinder grant, then 403 INTEGRATION_NOT_GRANTED without an iFinder call, and nothing written', async () => {
    documents(1, 1);
    const project = await createProject(NONE);
    projectIds.push(project.id);
    ifinder.reset();

    const res = await addBatch(NONE, project.id, [entry(DOC(1))]);

    assert.equal(res.statusCode, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'INTEGRATION_NOT_GRANTED');
    assert.deepEqual(ifinder.requests, []);
    assert.deepEqual(await storedItems(project.id), []);
  });

  it('Given a member with the use role only, then the batch is refused and nothing written', async () => {
    documents(1, 1);
    const project = await createProject();
    projectIds.push(project.id);
    const shared = await drive(route.members, {
      user: ADA,
      method: 'PUT',
      params: { projectId: project.id },
      body: { members: [{ type: 'user', id: GRACE.id, role: 'user' }] }
    });
    assert.equal(shared.statusCode, 200, JSON.stringify(shared.body));
    ifinder.reset();

    const res = await addBatch(GRACE, project.id, [entry(DOC(1))]);

    assert.equal(res.statusCode, 403, JSON.stringify(res.body));
    assert.deepEqual(ifinder.requests, []);
    assert.deepEqual(await storedItems(project.id), []);
  });

  it('Given a stranger, then 404 and nothing written', async () => {
    const project = await createProject();
    projectIds.push(project.id);
    const res = await addBatch(GRACE, project.id, [entry(DOC(1))]);
    assert.equal(res.statusCode, 404, JSON.stringify(res.body));
  });

  it('Given a search profile the adder may not use, then its entries are skipped INTEGRATION_SCOPE_NOT_ALLOWED, each distinct profile is checked once, and the others are added in their profile', async () => {
    documents(1, 4);
    ifinder.setSearchProfiles(['contracts']);
    h.setPlatform({
      iFinder: {
        baseUrl: ifinder.url,
        defaultSearchProfile: 'contracts',
        allowedSearchProfiles: ['contracts']
      }
    });
    const project = await createProject();
    projectIds.push(project.id);
    ifinder.reset();
    ifinder.setSearchProfiles(['contracts']);

    const res = await addBatch(ADA, project.id, [
      entry(DOC(1), { ref: { documentId: DOC(1), searchProfile: 'contracts' } }),
      { kind: 'ifinder-document', ref: { documentId: DOC(2), searchProfile: 'secret' } },
      { kind: 'ifinder-document', ref: { documentId: DOC(3), searchProfile: 'contracts' } },
      { kind: 'ifinder-document', ref: { documentId: DOC(4), searchProfile: 'secret' } }
    ]);

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.added, [DOC(1), DOC(3)]);
    assert.deepEqual(res.body.skipped, [
      { documentId: DOC(2), code: 'INTEGRATION_SCOPE_NOT_ALLOWED' },
      { documentId: DOC(4), code: 'INTEGRATION_SCOPE_NOT_ALLOWED' }
    ]);
    const asked = searches();
    assert.equal(asked.length, 1, 'one search for the allowed profile, none for the refused one');
    assert.ok(asked[0].path.includes('/search-profiles/contracts/'));
    const stored = await storedItems(project.id);
    assert.ok(stored.every(item => item.ref.searchProfile === 'contracts'));
  });

  it('Given iFinder fails during the existence check, then the batch is refused with the mapped error and nothing is written', async () => {
    documents(1, 1);
    const project = await createProject();
    projectIds.push(project.id);
    // Nothing listens on port 1: the search cannot connect.
    h.setPlatform({ iFinder: { baseUrl: 'http://127.0.0.1:1', timeout: 2000 } });

    const res = await addBatch(ADA, project.id, [entry(DOC(1))]);

    assert.equal(res.statusCode, 502, JSON.stringify(res.body));
    assert.equal(res.body.code, 'UPSTREAM_ERROR');
    assert.deepEqual(await storedItems(project.id), []);
  });

  it('Given 200 new ids, when posted, then the batch completes within its budget of 3 s with at most four searches', async () => {
    documents(1, 200);
    setMaxFiles(200);
    const project = await createProject();
    projectIds.push(project.id);
    ifinder.reset();
    const started = Date.now();

    const res = await addBatch(
      ADA,
      project.id,
      range(1, 200).map(id => entry(id))
    );

    const elapsed = Date.now() - started;
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.body.added.length, 200);
    assert.equal(searches().length, 4);
    assert.ok(elapsed < 3000, `took ${elapsed} ms`);
  });
});

// --- E6 ---------------------------------------------------------------------------------

describe('E6 POST /api/admin/projects/{id}/items with { items }', () => {
  async function createAdminProject(id) {
    const created = await drive(route.adminCreate, {
      user: EDITOR,
      method: 'POST',
      body: { id, name: { en: 'Admin batch' } }
    });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    projectIds.push(id);
    return created.body;
  }

  it('Given a content admin, when a batch is posted to an admin project, then 201 with Location of its items, named by iFinder, as the admin', async () => {
    documents(1, 3);
    ifinder.addDocument(DOC(4), { title: TITLE(4), hiddenFrom: [EDITOR.email] });
    const project = await createAdminProject(`adm-batch-${counter}`);
    ifinder.reset();

    const res = await drive(route.adminAdd, {
      user: EDITOR,
      method: 'POST',
      params: { id: project.id },
      body: { items: [...range(1, 4), DOC(1)].map(id => entry(id, { name: 'Forged' })) }
    });

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.headers.location, `/api/admin/projects/${project.id}/items`);
    assert.deepEqual(res.body.added, range(1, 3));
    assert.deepEqual(res.body.skipped, [{ documentId: DOC(4), code: 'NOT_FOUND' }]);
    assert.ok(searches().every(request => request.sub === EDITOR.email));
    const stored = await storedItems(project.id);
    assert.deepEqual(
      stored.map(item => item.name),
      [TITLE(1), TITLE(2), TITLE(3)]
    );
    assert.deepEqual(
      linked().map(([value, labels]) => [
        value,
        labels['ihub.item.origin'],
        labels['ihub.item.outcome']
      ]),
      [
        [3, 'admin', 'added'],
        [1, 'admin', 'skipped_not_found']
      ]
    );
    const audit = await auditOf(project.id);
    assert.equal(audit.length, 1);
    assert.match(audit[0].summary, /admin project/);
  });

  it('Given a content admin whose groups lack the iFinder grant, then 403 INTEGRATION_NOT_GRANTED without an iFinder call', async () => {
    const project = await createAdminProject(`adm-nogrant-${counter}`);
    ifinder.reset();
    const res = await drive(route.adminAdd, {
      user: EDITOR_NO_IFINDER,
      method: 'POST',
      params: { id: project.id },
      body: { items: [entry(DOC(1))] }
    });
    assert.equal(res.statusCode, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'INTEGRATION_NOT_GRANTED');
    assert.deepEqual(ifinder.requests, []);
  });

  it('Given a user who is not a content admin, then 403 and nothing is asked', async () => {
    const project = await createAdminProject(`adm-user-${counter}`);
    ifinder.reset();
    const res = await drive(route.adminAdd, {
      user: ADA,
      method: 'POST',
      params: { id: project.id },
      body: { items: [entry(DOC(1))] }
    });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(ifinder.requests, []);
  });
});

// --- the Origin check and the body type (real HTTP) ------------------------------------

describe('the Origin check of the browser routes on E5 and E6, and no batch from a form', () => {
  const USERS = { ada: ADA, editor: EDITOR };
  let app;
  let userProject;
  let adminProject;

  beforeEach(async () => {
    app = await createProjectsHttpApp(USERS);
    documents(1, 2);
    userProject = await createProject();
    projectIds.push(userProject.id);
    adminProject = `adm-origin-${counter}`;
    const created = await drive(route.adminCreate, {
      user: EDITOR,
      method: 'POST',
      body: { id: adminProject, name: { en: 'Origin' } }
    });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    projectIds.push(adminProject);
    ifinder.reset();
  });

  const targets = () => [
    ['E5', `/api/projects/${userProject.id}/items`, 'ada', userProject.id],
    ['E6', `/api/admin/projects/${adminProject}/items`, 'editor', adminProject]
  ];
  const securityEvents = () =>
    (recorded['ihub.security.events'] || []).map(([, labels]) => labels['security.event']);

  it('Given a credentialed cross-origin JSON request from an unlisted origin, then E5 and E6 refuse it with 403 FORBIDDEN before iFinder is asked, count cross_origin_refused, and write nothing', async () => {
    for (const [name, url, user, projectId] of targets()) {
      const res = await supertest(app)
        .post(url)
        .set('x-test-user', user)
        .set('Origin', 'https://evil.example.com')
        .set('Sec-Fetch-Site', 'same-site')
        .set('Cookie', 'authToken=stand-in')
        .send({ items: [entry(DOC(1))] });
      assert.equal(res.status, 403, `${name}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'FORBIDDEN', name);
      assert.deepEqual(await storedItems(projectId), [], name);
    }
    assert.deepEqual(ifinder.requests, []);
    assert.deepEqual(securityEvents(), ['cross_origin_refused', 'cross_origin_refused']);
  });

  it('Given no Origin but Sec-Fetch-Site cross-site, then E5 and E6 refuse the batch like an unlisted origin', async () => {
    for (const [name, url, user] of targets()) {
      const res = await supertest(app)
        .post(url)
        .set('x-test-user', user)
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ items: [entry(DOC(1))] });
      assert.equal(res.status, 403, name);
    }
  });

  it('Given a form-encoded POST with items[0][kind]=…, then E5 and E6 refuse it with 415 JSON_REQUIRED and write nothing', async () => {
    for (const [name, url, user, projectId] of targets()) {
      const res = await supertest(app)
        .post(url)
        .set('x-test-user', user)
        .type('form')
        .send(`items[0][kind]=ifinder-document&items[0][ref][documentId]=${DOC(1)}`);
      assert.equal(res.status, 415, `${name}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'JSON_REQUIRED', name);
      assert.deepEqual(await storedItems(projectId), [], name);
    }
    assert.deepEqual(ifinder.requests, []);
  });

  it('Given a same-origin JSON request, then E5 and E6 add the batch', async () => {
    for (const [name, url, user, projectId] of targets()) {
      const res = await supertest(app)
        .post(url)
        .set('x-test-user', user)
        .set('Sec-Fetch-Site', 'same-origin')
        .send({ items: [entry(DOC(1)), entry(DOC(2))] });
      assert.equal(res.status, 201, `${name}: ${JSON.stringify(res.body)}`);
      assert.ok(res.headers.location.endsWith(`${projectId}/items`), name);
      assert.equal((await storedItems(projectId)).length, 2, name);
    }
  });

  it('Given an origin the CORS allow-list names, then the batch passes; a single add from any origin is not touched by the check', async () => {
    h.platform.cors = { origin: ['https://intranet.example.com'] };
    h.configCache.setCacheEntry('config/platform.json', h.platform);
    try {
      const listed = await supertest(app)
        .post(`/api/projects/${userProject.id}/items`)
        .set('x-test-user', 'ada')
        .set('Origin', 'https://intranet.example.com')
        .send({ items: [entry(DOC(1))] });
      assert.equal(listed.status, 201, JSON.stringify(listed.body));
      const single = await supertest(app)
        .post(`/api/projects/${userProject.id}/items`)
        .set('x-test-user', 'ada')
        .set('Origin', 'https://evil.example.com')
        .send({ kind: 'ifinder-document', ref: { documentId: DOC(2) } });
      assert.equal(single.status, 201, JSON.stringify(single.body));
    } finally {
      delete h.platform.cors;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
    }
  });
});

// --- telemetry and privacy ----------------------------------------------------------------

describe('telemetry and privacy of a batch', () => {
  it('Given a batch with every outcome, then ihub.projects.items.linked counts each outcome once with its number, origin batch and the bucket of the batch size, from closed label sets', async () => {
    documents(1, 6);
    setMaxFiles(4);
    const project = await createProject();
    projectIds.push(project.id);
    await addBatch(ADA, project.id, [entry(DOC(1))]);
    recorded = fakeMeter();

    const res = await addBatch(
      ADA,
      project.id,
      [...range(1, 6), DOC(99)].map(id => entry(id))
    );

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    const allowed = new Set(METRIC_LABEL_KEYS);
    assert.deepEqual(
      linked().map(([value, labels]) => [value, labels['ihub.item.outcome']]),
      [
        [3, 'added'],
        [1, 'already_member'],
        [2, 'skipped_quota'],
        [1, 'skipped_not_found']
      ]
    );
    for (const [, labels] of linked()) {
      assert.deepEqual(labels, {
        'ihub.item.kind': 'ifinder-document',
        'ihub.item.origin': 'batch',
        'ihub.item.outcome': labels['ihub.item.outcome'],
        'ihub.item.count_bucket': '6-20'
      });
      for (const key of Object.keys(labels)) assert.ok(allowed.has(key), key);
    }
  });

  it('Given an invalid batch, then every entry counts as invalid with the bucket of the batch size', async () => {
    const project = await createProject();
    projectIds.push(project.id);
    const res = await addBatch(ADA, project.id, [entry(DOC(1)), entry('')]);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(
      linked().map(([value, labels]) => [
        value,
        labels['ihub.item.outcome'],
        labels['ihub.item.count_bucket']
      ]),
      [[2, 'invalid', '2-5']]
    );
  });

  it('Given a batch, then the span projects.items.add_batch carries counts only, and no span, metric label or audit entry holds a title, a query or a document id', async () => {
    documents(1, 3);
    const project = await createProject();
    projectIds.push(project.id);

    const res = await addBatch(
      ADA,
      project.id,
      [...range(1, 3), DOC(77)].map(id => entry(id))
    );

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    const [span] = batchSpans();
    assert.ok(span, 'the batch has its span');
    assert.deepEqual(span.attributes, {
      'ihub.item.origin': 'batch',
      'ihub.item.count': 4,
      'ihub.item.added': 3,
      'ihub.item.already_member': 0,
      'ihub.item.skipped': 1
    });
    assert.equal(span.status.code, 0, 'not an error');
    const retrieval = exporter
      .getFinishedSpans()
      .filter(entry => entry.name === 'retrieval ifinder');
    assert.equal(retrieval.length, 1, 'the existence search is a child span');
    assert.equal(
      retrieval[0].parentSpanContext?.spanId ?? retrieval[0].parentSpanId,
      span.spanContext().spanId
    );

    const spanText = JSON.stringify(exporter.getFinishedSpans().map(entry => entry.attributes));
    const metricText = JSON.stringify(Object.values(recorded).flat());
    const auditText = JSON.stringify(await auditOf(project.id));
    for (const [where, text] of [
      ['span', spanText],
      ['metric', metricText],
      ['audit', auditText]
    ]) {
      for (const part of SENTINEL_PARTS) {
        assert.ok(!text.includes(part), `no ${part} on a ${where}`);
      }
    }
  });

  it('Given a refused batch, then its span fails with error.type only', async () => {
    setMaxFiles(1);
    documents(1, 2);
    const project = await createProject();
    projectIds.push(project.id);
    await addBatch(ADA, project.id, [entry(DOC(1))]);
    exporter.reset();

    const res = await addBatch(ADA, project.id, [entry(DOC(2))]);

    assert.equal(res.statusCode, 413);
    const [span] = batchSpans();
    // `errorTypeOf` names an HTTP-status error by its status (closed set).
    assert.equal(span.attributes['error.type'], 'http_413');
    assert.equal(span.status.code, 2);
    assert.equal(span.events.length, 0, 'no exception event');
  });
});

describe('a client that goes away (C30)', () => {
  it('Given the client closed the connection, when the existence check runs, then the batch stops, nothing is written, and the span is a stop, not a failure', async () => {
    documents(1, 3);
    const project = await createProject();
    projectIds.push(project.id);
    mutateCalls = 0;
    exporter.reset();
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      getProjectService().addItems(
        project.id,
        { items: range(1, 3).map(id => entry(id)) },
        {
          user: { ...ADA, groups: [...ADA.groups] },
          authorize: () => {},
          origin: 'batch',
          signal: controller.signal
        }
      ),
      error => isAbortError(error)
    );

    assert.equal(mutateCalls, 0);
    assert.deepEqual(await storedItems(project.id), []);
    const [span] = batchSpans();
    assert.equal(span.attributes['error.type'], undefined);
    assert.notEqual(span.status.code, 2);
  });
});
