// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * D-4: a saved iFinder search counts as its hits. `itemQuotaWeight(item)`
 * (`projectConstants.js`) weighs an `ifinder-query` item `maxResults ?? 10`
 * and every other item 1, and every place that measures a project against
 * `limits.maxFiles` adds up weights instead of counting items:
 *
 *  1. `ProjectService.createAdminProject` (the items of a new admin project);
 *  2. `ProjectService._checkItemQuota` (single add, ingest refresh/replace);
 *  3. `ProjectService.addItem`;
 *  4. `ProjectService._transferItem` before the copy;
 *  5. `ProjectService._transferItem` under the target's lock;
 *  6. `ProjectIngestService` (both calls go through `_checkItemQuota` with the
 *     item itself left out);
 *  7. `itemImport.importFile` (the room of a ZIP archive);
 *
 * plus two places the plan's list (K9) did not name: the receive check of an
 * upload (`projectItemRoutes.receiveUpload`), and `updateItem` when a saved
 * search asks for more hits. The batch add (`addItems`) fills by weight too.
 *
 * A project that already weighs more than the limit (after the upgrade)
 * keeps every item: only adds are refused, with `QUOTA_FILES details.used`.
 *
 * The usage a project reports carries the weight too (`usage.weight`, beside
 * the item count `usage.items`), so the usage bar and the client's pre-checks
 * measure what the server measures; a project stored before the weight was
 * recorded gets it filled in on read.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import supertest from 'supertest';

// The audit log is written below the contents directory: a scratch one, set before anything loads.
const contentsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-quota-weight-'));
process.env.CONTENTS_DIR = contentsDir;

const { createHarness, captureRoutes } = await import('./helpers/ifinderTierHarness.js');
const { createProjectsHttpApp } = await import('./helpers/projectsHttpApp.js');

const GROUP = ['authenticated'];
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: GROUP };
const EDITOR = {
  id: 'user-editor',
  name: 'Editor',
  email: 'editor@example.com',
  isContentAdmin: true,
  groups: GROUP
};

const h = await createHarness({ users: [ADA, EDITOR] });
const { ifinder, drive } = h;
const { DEFAULT_IFINDER_QUERY_RESULTS, itemQuotaWeight, quotaWeightOf } =
  await import('../services/projects/projectConstants.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { getProjectService } = await import('../services/projects/ProjectService.js');
const { importFile } = await import('../services/projects/itemImport.js');
const { default: registerAdminProjectsRoutes } = await import('../routes/admin/projects.js');

const adminRoutes = captureRoutes(registerAdminProjectsRoutes).routes;
const adminHandlers = (method, suffix) =>
  adminRoutes.find(entry => entry.method === method && entry.routePath.endsWith(suffix)).handlers;

const route = {
  create: h.handlersFor('post', '/api/projects'),
  add: h.handlersFor('post', '/api/projects/:projectId/items'),
  update: h.handlersFor('patch', '/api/projects/:projectId/items/:itemId'),
  remove: h.handlersFor('delete', '/api/projects/:projectId/items/:itemId'),
  get: h.handlersFor('get', '/api/projects/:projectId'),
  list: h.handlersFor('get', '/api/projects'),
  adminCreate: adminHandlers('post', '/api/admin/projects')
};

const search = (maxResults, query = 'contracts') => ({
  kind: 'ifinder-query',
  ref: maxResults === undefined ? { query } : { query, maxResults }
});
const DOC = n => `doc-${n}`;

function setMaxFiles(maxFiles) {
  h.platform.projects = { ...h.platform.projects, limits: { maxProjectsPerUser: 0, maxFiles } };
  h.configCache.setCacheEntry('config/platform.json', h.platform);
}

async function createProject(name = 'Tender') {
  const created = await drive(route.create, { user: ADA, method: 'POST', body: { name } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.body));
  return created.body;
}

const addOne = (projectId, body) =>
  drive(route.add, { user: ADA, method: 'POST', params: { projectId }, body });

async function addOk(projectId, body) {
  const res = await addOne(projectId, body);
  assert.ok([200, 201].includes(res.statusCode), JSON.stringify(res.body));
  return res.body;
}

/** `count` documents of the fake iFinder, linked in one batch. */
async function addDocuments(projectId, from, count) {
  const items = [];
  for (let n = from; n < from + count; n++) {
    ifinder.addDocument(DOC(n), { title: `Title ${n}`, content: 'text' });
    items.push({ kind: 'ifinder-document', ref: { documentId: DOC(n) } });
  }
  const res = await addOne(projectId, { items });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.equal(res.body.added.length, count);
}

/**
 * A project of ADA's at 85 of 100: eight saved searches of the default
 * weight (80) and five documents.
 */
async function projectAt85() {
  setMaxFiles(100);
  const project = await createProject();
  for (let n = 0; n < 8; n++) await addOk(project.id, search(undefined, `query ${n}`));
  await addDocuments(project.id, 1, 5);
  assert.equal(quotaWeightOf(await storedItems(project.id)), 85);
  return project;
}

async function storedItems(projectId) {
  return (await getProjectRepository().get(projectId))?.items || [];
}

beforeEach(() => {
  h.reset();
  setMaxFiles(100);
});

after(async () => {
  await h.close();
  await fs.rm(contentsDir, { recursive: true, force: true });
});

describe('itemQuotaWeight and quotaWeightOf', () => {
  it('Given a saved search, then it weighs its maxResults, or 10 without one; every other item weighs 1', () => {
    assert.equal(DEFAULT_IFINDER_QUERY_RESULTS, 10);
    assert.equal(itemQuotaWeight(search(20)), 20);
    assert.equal(itemQuotaWeight(search(1)), 1);
    assert.equal(itemQuotaWeight(search(100)), 100);
    assert.equal(itemQuotaWeight(search(undefined)), 10);
    assert.equal(itemQuotaWeight({ kind: 'ifinder-query' }), 10, 'no ref at all');
    for (const kind of ['ifinder-document', 'upload', 'url', 'page', 'website']) {
      assert.equal(itemQuotaWeight({ kind, ref: { maxResults: 50 } }), 1, kind);
    }
  });

  it('Given a stored maxResults that is not a positive integer, then the default 10 applies', () => {
    for (const maxResults of [0, -3, 2.5, 'many', null, Number.NaN]) {
      assert.equal(itemQuotaWeight(search(maxResults)), 10, String(maxResults));
    }
    // A hand-edited number in quotes still counts as the hits it asks for.
    assert.equal(itemQuotaWeight(search('20')), 20);
  });

  it('Given no item or no list, then nothing is weighed', () => {
    assert.equal(itemQuotaWeight(null), 1);
    assert.equal(quotaWeightOf(undefined), 0);
    assert.equal(quotaWeightOf([]), 0);
    assert.equal(quotaWeightOf([search(20), search(undefined), { kind: 'ifinder-document' }]), 31);
  });
});

describe('single add and _checkItemQuota (sites 2 and 3)', () => {
  it('Given a saved search with maxResults 20 and a project at 85 of 100, then adding it is refused (D-4)', async () => {
    const project = await projectAt85();

    const res = await addOne(project.id, search(20, 'tenders'));

    assert.equal(res.statusCode, 413, JSON.stringify(res.body));
    assert.equal(res.body.code, 'QUOTA_FILES');
    assert.deepEqual(res.body.details, { limit: 100, used: 85 });
    assert.equal((await storedItems(project.id)).length, 13, 'nothing was written');
  });

  it('Given a project at 85 of 100, then a saved search of 15 fills it, and nothing more fits', async () => {
    const project = await projectAt85();

    await addOk(project.id, search(15, 'tenders'));
    const full = await addOne(project.id, search(1, 'one more'));

    assert.equal(full.statusCode, 413);
    assert.deepEqual(full.body.details, { limit: 100, used: 100 });
  });

  it('Given a saved search without maxResults, then it weighs 10: at 91 of 100 it is refused', async () => {
    setMaxFiles(100);
    const project = await createProject();
    await addOk(project.id, search(91, 'big'));

    const res = await addOne(project.id, search(undefined, 'default'));

    assert.equal(res.statusCode, 413);
    assert.deepEqual(res.body.details, { limit: 100, used: 91 });
  });

  it('Given an item left out (ingest replacing its own file), then the project is weighed without it', () => {
    setMaxFiles(20);
    const service = getProjectService();
    const upload = { id: 'itm_up', kind: 'upload' };
    const project = { items: [{ id: 'itm_s', ...search(20) }, upload], usage: { bytes: 0 } };

    // What `ProjectIngestService` does: `_checkItemQuota(withoutItem(project, itemId), ...)`.
    assert.throws(
      () => service._checkItemQuota({ ...project, items: project.items.filter(e => e !== upload) }),
      error => error.code === 'QUOTA_FILES' && error.details.used === 20
    );
    setMaxFiles(21);
    assert.doesNotThrow(() =>
      service._checkItemQuota({ ...project, items: project.items.filter(e => e !== upload) })
    );
  });
});

describe('batch add (addItems)', () => {
  it('Given a saved search of 95 and a limit of 100, then a batch of 8 documents adds 5 and skips 3 QUOTA_FILES', async () => {
    const project = await createProject();
    await addOk(project.id, search(95));
    const items = [];
    for (let n = 1; n <= 8; n++) {
      ifinder.addDocument(DOC(n), { title: `Title ${n}`, content: 'text' });
      items.push({ kind: 'ifinder-document', ref: { documentId: DOC(n) } });
    }

    const res = await addOne(project.id, { items });

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.body.added.length, 5);
    assert.deepEqual(
      res.body.skipped.map(entry => entry.code),
      ['QUOTA_FILES', 'QUOTA_FILES', 'QUOTA_FILES']
    );
    assert.equal(quotaWeightOf(await storedItems(project.id)), 100);
  });
});

describe('the documents a project may hold from iFinder', () => {
  it('Given a limit of 1,000, then 200 iFinder documents fill their share and other items still fit', async () => {
    setMaxFiles(1000);
    const project = await createProject();
    await addOk(project.id, search(95, 'a'));
    await addOk(project.id, search(95, 'b'));
    await addDocuments(project.id, 1, 8);

    const refused = await addOne(project.id, search(5, 'c'));
    assert.equal(refused.statusCode, 413, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'QUOTA_FILES');
    assert.deepEqual(refused.body.details, { limit: 200, used: 198, source: 'ifinder' });

    const items = [20, 21, 22, 23].map(n => {
      ifinder.addDocument(DOC(n), { title: `Title ${n}`, content: 'text' });
      return { kind: 'ifinder-document', ref: { documentId: DOC(n) } };
    });
    const batch = await addOne(project.id, { items });
    assert.equal(batch.statusCode, 201, JSON.stringify(batch.body));
    assert.equal(batch.body.added.length, 2);
    assert.deepEqual(
      batch.body.skipped.map(entry => entry.code),
      ['QUOTA_FILES', 'QUOTA_FILES']
    );

    const stored = await getProjectRepository().get(project.id);
    assert.equal(quotaWeightOf(stored.items), 200);
    // A file or a web page is stored in the project: only the project's limit applies.
    getProjectService()._checkItemQuota(stored, { bytes: 1 });
    getProjectService()._checkItemQuota(stored, { item: { kind: 'url', ref: {} } });
  });
});

describe('updateItem (a saved search asking for more hits)', () => {
  it('Given a project at 85 of 100, then raising a saved search from 10 to 30 is refused and lowering it is allowed', async () => {
    const project = await projectAt85();
    const saved = (await storedItems(project.id)).find(item => item.kind === 'ifinder-query');
    const update = ref =>
      drive(route.update, {
        user: ADA,
        method: 'PATCH',
        params: { projectId: project.id, itemId: saved.id },
        body: { ref }
      });

    const raised = await update({ query: saved.ref.query, maxResults: 30 });
    assert.equal(raised.statusCode, 413, JSON.stringify(raised.body));
    assert.equal(raised.body.code, 'QUOTA_FILES');
    assert.deepEqual(raised.body.details, { limit: 100, used: 75 });

    const fits = await update({ query: saved.ref.query, maxResults: 25 });
    assert.equal(fits.statusCode, 200, JSON.stringify(fits.body));

    const lowered = await update({ query: saved.ref.query, maxResults: 5 });
    assert.equal(lowered.statusCode, 200, JSON.stringify(lowered.body));
    assert.equal(quotaWeightOf(await storedItems(project.id)), 80);
  });

  it('Given a project over the limit, then a saved search that keeps its weight can still be renamed or re-queried', async () => {
    const project = await createProject();
    await addOk(project.id, search(60, 'a'));
    await addOk(project.id, search(40, 'b'));
    setMaxFiles(50);
    const saved = (await storedItems(project.id))[0];

    const res = await drive(route.update, {
      user: ADA,
      method: 'PATCH',
      params: { projectId: project.id, itemId: saved.id },
      body: { name: 'Renamed', ref: { query: 'other', maxResults: 60 } }
    });

    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  });
});

describe('a project over the limit after the upgrade', () => {
  it('Given items that weigh more than the limit, then it keeps every item, refuses adds with details.used, and removing makes room', async () => {
    const project = await createProject();
    await addOk(project.id, search(60, 'a'));
    await addOk(project.id, search(40, 'b'));
    setMaxFiles(50);

    assert.equal((await storedItems(project.id)).length, 2, 'nothing is dropped');
    const refused = await addOne(project.id, search(1, 'c'));
    assert.equal(refused.statusCode, 413);
    assert.deepEqual(refused.body.details, { limit: 50, used: 100 });

    const [first] = await storedItems(project.id);
    const removed = await drive(route.remove, {
      user: ADA,
      method: 'DELETE',
      params: { projectId: project.id, itemId: first.id }
    });
    assert.equal(removed.statusCode, 204, JSON.stringify(removed.body));
    await addOk(project.id, search(10, 'c'));
    assert.equal(quotaWeightOf(await storedItems(project.id)), 50);
  });
});

describe('createAdminProject (site 1)', () => {
  it('Given a new admin project whose saved searches weigh more than the limit, then it is refused with QUOTA_FILES', async () => {
    setMaxFiles(25);
    const res = await drive(route.adminCreate, {
      user: EDITOR,
      method: 'POST',
      body: {
        id: 'adm-weight-over',
        name: { en: 'Weighed' },
        items: [
          { ...search(20, 'a'), name: 'A' },
          { ...search(undefined, 'b'), name: 'B' }
        ]
      }
    });

    assert.equal(res.statusCode, 413, JSON.stringify(res.body));
    assert.equal(res.body.code, 'QUOTA_FILES');
    assert.equal(await getProjectRepository().get('adm-weight-over'), null);
  });

  it('Given the same items within the limit, then it is created', async () => {
    setMaxFiles(30);
    const res = await drive(route.adminCreate, {
      user: EDITOR,
      method: 'POST',
      body: {
        id: 'adm-weight-fits',
        name: { en: 'Weighed' },
        items: [
          { ...search(20, 'a'), name: 'A' },
          { ...search(undefined, 'b'), name: 'B' }
        ]
      }
    });

    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  });
});

describe('transfer (sites 4 and 5)', () => {
  it('Given a saved search of 20 and a target at 85 of 100, then copying and moving it are refused and nothing changes', async () => {
    const target = await projectAt85();
    const source = await createProject('Source');
    await addOk(source.id, search(20, 'moved'));
    const [saved] = await storedItems(source.id);
    const service = getProjectService();

    for (const mode of ['copy', 'move']) {
      const result = await service.transferItems(source.id, [saved.id], target.id, {
        mode,
        user: ADA
      });
      assert.deepEqual(result.transferred, [], mode);
      assert.equal(result.failed[0].code, 'QUOTA_FILES', mode);
    }
    assert.equal((await storedItems(source.id)).length, 1);
    assert.equal(quotaWeightOf(await storedItems(target.id)), 85);
  });

  it('Given room for it, then the saved search is copied and the target weighs 20 more', async () => {
    setMaxFiles(100);
    const target = await createProject('Target');
    const source = await createProject('Source');
    await addOk(source.id, search(20, 'copied'));
    const [saved] = await storedItems(source.id);

    const result = await getProjectService().transferItems(source.id, [saved.id], target.id, {
      mode: 'copy',
      user: ADA
    });

    assert.equal(result.failed.length, 0, JSON.stringify(result.failed));
    assert.equal(quotaWeightOf(await storedItems(target.id)), 20);
  });
});

describe('usage.weight: the weight a project reports', () => {
  const openProject = projectId => drive(route.get, { user: ADA, params: { projectId } });
  const listed = async projectId =>
    (await drive(route.list, { user: ADA })).body.items.find(entry => entry.id === projectId);

  it('Given five saved searches of 20 and a limit of 100, then usage says 5 items of weight 100, stored and sent', async () => {
    setMaxFiles(100);
    const project = await createProject();
    for (let n = 0; n < 5; n++) await addOk(project.id, search(20, `query ${n}`));

    const stored = await getProjectRepository().get(project.id);
    assert.deepEqual(stored.usage, { items: 5, weight: 100, bytes: 0 });

    const opened = await openProject(project.id);
    assert.equal(opened.statusCode, 200, JSON.stringify(opened.body));
    assert.deepEqual(opened.body.usage, { items: 5, weight: 100, bytes: 0 });
    assert.deepEqual((await listed(project.id)).usage, { items: 5, weight: 100, bytes: 0 });

    // What the usage bar now shows is what the server refuses on.
    const refused = await addOne(project.id, search(1, 'one more'));
    assert.equal(refused.statusCode, 413);
    assert.deepEqual(refused.body.details, { limit: 100, used: 100 });
  });

  it('Given a project stored before the weight was recorded, then a read fills it in without writing, and the next write stores it', async () => {
    const project = await createProject();
    await addOk(project.id, search(20, 'old'));
    const repo = getProjectRepository();
    const { USER_PROJECTS_NAMESPACE } = await import('../services/projects/ProjectRepository.js');
    // Rewrite the document as a project of before this change: usage without a weight.
    const doc = await repo.documents.get(USER_PROJECTS_NAMESPACE, project.id);
    const { weight: _weight, ...oldUsage } = doc.data.usage;
    await repo.documents.put(
      USER_PROJECTS_NAMESPACE,
      project.id,
      { ...doc.data, usage: oldUsage },
      { ownerId: ADA.id, etag: doc.etag }
    );
    assert.deepEqual((await repo.documents.get(USER_PROJECTS_NAMESPACE, project.id)).data.usage, {
      items: 1,
      bytes: 0
    });

    assert.equal((await repo.get(project.id)).usage.weight, 20);
    assert.equal(
      (await repo.listOwned(ADA.id)).find(entry => entry.id === project.id).usage.weight,
      20
    );
    assert.deepEqual((await openProject(project.id)).body.usage, {
      items: 1,
      bytes: 0,
      weight: 20
    });
    assert.equal((await listed(project.id)).usage.weight, 20);
    assert.equal(
      (await repo.documents.get(USER_PROJECTS_NAMESPACE, project.id)).data.usage.weight,
      undefined,
      'a read does not write'
    );

    await addOk(project.id, search(5, 'new'));
    assert.deepEqual((await repo.documents.get(USER_PROJECTS_NAMESPACE, project.id)).data.usage, {
      items: 2,
      weight: 25,
      bytes: 0
    });
  });
});

describe('the room of a ZIP archive (site 7)', () => {
  it('Given a project weighing 98 of 100, then an archive of 5 files adds 2 and skips the rest', async () => {
    setMaxFiles(100);
    const zip = new JSZip();
    for (let n = 1; n <= 5; n++) zip.file(`file-${n}.txt`, `text ${n}`);
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const added = [];
    const service = {
      addItem: async (_projectId, input) => {
        added.push(input.name);
        return { item: { id: `itm_${added.length}`, name: input.name } };
      }
    };
    const project = {
      id: 'prj_zip',
      items: [search(90), search(8)],
      usage: { bytes: 0 }
    };

    const result = await importFile(
      service,
      project,
      { bytes, name: 'files.zip', contentType: 'application/zip' },
      {
        user: ADA,
        limits: { maxFiles: 100, maxFileBytes: 1024 * 1024, maxProjectBytes: 10 * 1024 * 1024 }
      }
    );

    assert.equal(added.length, 2, JSON.stringify(result.skipped));
    assert.equal(result.items.length, 2);
    assert.equal(result.skipped.length, 3);
  });
});

describe('the receive check of an upload', () => {
  it('Given a project whose saved searches fill it, then an upload is refused with 413 before it is stored', async () => {
    setMaxFiles(20);
    const project = await createProject();
    await addOk(project.id, search(20));
    const service = getProjectService();
    const ingest = service.ingest;
    const tempDirs = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-quota-upload-'));
    service.ingest = { newTempDir: () => fs.mkdtemp(path.join(tempDirs, 'u-')) };
    try {
      const app = await createProjectsHttpApp({ ada: ADA });
      const res = await supertest(app)
        .post(`/api/projects/${project.id}/items`)
        .set('x-test-user', 'ada')
        .field('kind', 'upload')
        .attach('file', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' });

      assert.equal(res.status, 413, JSON.stringify(res.body));
      assert.equal(res.body.code, 'QUOTA_FILES');
      assert.deepEqual(res.body.details, { limit: 20, used: 20 });
      assert.equal((await storedItems(project.id)).length, 1);
    } finally {
      service.ingest = ingest;
      await fs.rm(tempDirs, { recursive: true, force: true });
    }
  });
});
