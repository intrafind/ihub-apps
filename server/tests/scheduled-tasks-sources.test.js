// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sources of a scheduled task beside uploads and connected systems: a
 * website, an iHub page, a document of a project, and whole projects
 * (`projectIds`). Each is read with the rules it has elsewhere (the SSRF guard
 * and the certificate whitelist, the page's own access, the project's members)
 * and, for a run, again as the owner.
 *
 * A local HTTP(S) server plays the website. `localhost` is on
 * `ssl.domainWhitelist`; `127.0.0.1` is not, so the same server is refused there.
 *
 * Run: node --test server/tests/scheduled-tasks-sources.test.js
 */
import fsSync from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-task-sources-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
fsSync.mkdirSync(path.join(ROOT, 'contents', 'pages', 'en'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const harness = await import('./helpers/scheduledTaskHarness.js');
const { default: configCache } = await import('../configCache.js');
const { default: logger } = await import('../utils/logger.js');
const tasks = await import('../services/scheduler/tasks/taskService.js');
const { createAssignment, updateAssignment } =
  await import('../services/scheduler/tasks/assignments.js');
const { executeTaskRun } = await import('../services/scheduler/tasks/taskExecution.js');
const { getChatFileRepository } = await import('../services/chatFiles/ChatFileRepository.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');
const { ingestRequestFile } = await import('../services/chatFiles/fileUploadRequest.js');
const { refreshTaskFiles } = await import('../services/chatFiles/fileSources.js');
const { htmlTitle } = await import('../services/chatFiles/webSources.js');
const { chatFilePolicy } = await import('../services/chatFiles/chatFilePolicy.js');
const { getProjectService } = await import('../services/projects/ProjectService.js');
const { bootstrapProjects, shutdownProjects } = await import('../services/projects/bootstrap.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { LocalFileKeyProvider, _resetKeyProvider, registerKeyProvider } =
  await import('../crypto/KeyProvider.js');
const { openaiText } = await import('./loop/helpers/llmFixtures.js');
const { selfSignedCertificate } = await import('./helpers/mockIFinder.js');
const { serializeLogRecords } = await import('./helpers/serializeLogRecords.js');

const { APPS, principal, taskInput, setupHarness, teardownHarness, scriptedChatService } = harness;

const PLATFORM = {
  scheduledTasks: { maxTasksPerUser: 100 },
  ssl: { ignoreInvalidCertificates: true, domainWhitelist: ['localhost'] }
};
const FEATURES = {
  chatPersistence: true,
  scheduledTasks: true,
  projects: true,
  userProjects: true
};

/** path → { status?, type?, body } */
const pages = new Map();
let server;
let tlsServer;
let base = '';
let blockedBase = '';
let tlsBase = '';

function answer(req, res) {
  const page = pages.get(new URL(req.url, 'http://localhost').pathname);
  res.writeHead(page?.status || (page ? 200 : 404), {
    'content-type': page?.type || 'text/html; charset=utf-8',
    ...(page?.disposition ? { 'content-disposition': page.disposition } : {})
  });
  res.end(page?.body || 'not found');
}

async function listen(created) {
  await new Promise(resolve => created.listen(0, '127.0.0.1', resolve));
  return created.address().port;
}

const ada = () => principal({ id: 'user-ada', name: 'Ada' });
const grace = () => principal({ id: 'user-grace', name: 'Grace' });

before(async () => {
  await setupHarness({ platform: PLATFORM });
  // The key the project documents are encrypted with.
  registerKeyProvider(
    'local-file',
    () =>
      new LocalFileKeyProvider({ readMasterKey: () => 'a'.repeat(64), readPreviousKey: () => null })
  );
  _resetKeyProvider();
  configCache.setCacheEntry('config/workflows.json', []);
  await bootstrapProjects({ reconcile: false });
  server = http.createServer(answer);
  const port = await listen(server);
  base = `http://localhost:${port}`;
  blockedBase = `http://127.0.0.1:${port}`;
  const certificate = selfSignedCertificate();
  if (certificate) {
    tlsServer = https.createServer(certificate, answer);
    tlsBase = `https://localhost:${await listen(tlsServer)}`;
  }
  configCache.setCacheEntry('config/ui.json', {
    pages: {
      handbook: { title: { en: 'Team handbook' }, filePath: { en: 'pages/en/handbook.md' } },
      board: { title: 'Board', allowedGroups: ['board'], filePath: { en: 'pages/en/board.md' } },
      rules: { title: 'Rules', filePath: { en: 'pages/en/house-rules-2026.md' } }
    }
  });
});
after(async () => {
  shutdownProjects();
  await new Promise(resolve => server.close(resolve));
  if (tlsServer) await new Promise(resolve => tlsServer.close(resolve));
  await teardownHarness();
});
beforeEach(() => {
  harness.setPlatform(PLATFORM);
  configCache.setCacheEntry('config/features.json', FEATURES);
  configCache.setCacheEntry('config/apps.json', APPS);
});

const scopeOf = task => ({ type: 'task', id: task.id });

function attach(task, body, user = ada(), scope = scopeOf(task)) {
  return ingestRequestFile({
    req: { body },
    scope,
    ownerId: task.ownerId,
    policy: chatFilePolicy(),
    store: getChatFileRepository(),
    user
  });
}

const textOf = async (task, file) =>
  (await getChatFileRepository().getText(scopeOf(task), file.id)).text;

const refresh = (task, user = ada()) => refreshTaskFiles(task.id, user, { ownerId: task.ownerId });

/** Queue and execute one run; returns it with what the model was sent. */
async function runTask(user, task) {
  const queued = await tasks.requestRun(user, task.id);
  const { service, requests } = scriptedChatService([openaiText(['Done.'])]);
  const run = await executeTaskRun({ taskId: task.id, runId: queued.id }, { chatService: service });
  return { run, request: requests[0]?.body, sent: JSON.stringify(requests[0]?.body || {}) };
}

async function newProject(owner, name, documents = {}) {
  const service = getProjectService();
  const project = await service.createUserProject({ owner, content: { name } });
  const items = {};
  for (const [title, text] of Object.entries(documents)) {
    const { item } = await service.addItem(
      project.id,
      { kind: 'upload', name: title, text },
      { user: owner, wait: true }
    );
    items[title] = item;
  }
  return { project, items };
}

describe('a website as a source of a task', () => {
  it('stores the page as text under its title and reads it again before a run', async () => {
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    pages.set('/news', {
      body: '<html><head><title>News &amp; dates</title></head><body><main><p>MONDAY-EDITION of the news</p></main></body></html>'
    });
    const file = await attach(task, {
      source: { kind: 'url', ref: { url: `${base}/news` }, refreshOnRun: true }
    });
    assert.equal(file.name, 'News & dates');
    assert.equal(file.source.kind, 'url');
    assert.equal(file.source.refreshOnRun, true);
    assert.match(await textOf(task, file), /MONDAY-EDITION/);
    assert.doesNotMatch(await textOf(task, file), /<main>/);

    pages.set('/news', {
      body: '<html><head><title>Other title</title></head><body><main><p>TUESDAY-EDITION of the news</p></main></body></html>'
    });
    const { run, sent } = await runTask(user, task);
    assert.equal(run.status, 'succeeded');
    assert.match(sent, /TUESDAY-EDITION/);
    const [stored] = await getChatFileRepository().list(scopeOf(task));
    assert.equal(stored.name, 'News & dates', 'keeps the name it was added under');
  });

  it('keeps the last version when the page is gone', async () => {
    const task = await tasks.createTask(ada(), taskInput());
    pages.set('/gone', { body: '<html><body><main><p>LAST-VERSION</p></main></body></html>' });
    const file = await attach(task, {
      name: 'Status page',
      source: { kind: 'url', ref: { url: `${base}/gone` }, refreshOnRun: true }
    });
    assert.equal(file.name, 'Status page', 'the name the request gives');
    pages.delete('/gone');
    const [result] = await refresh(task);
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'SOURCE_GONE');
    assert.match(await textOf(task, file), /LAST-VERSION/);
  });

  it('stores the document an address serves, and refuses a type nothing reads', async () => {
    const task = await tasks.createTask(ada(), taskInput());
    pages.set('/prices.csv', { type: 'text/csv', body: 'item,price\nbolt,2\n' });
    pages.set('/export', {
      type: 'application/octet-stream',
      disposition: 'attachment; filename="prices.csv"',
      body: 'item,price\nnut,1\n'
    });
    pages.set('/logo.zip', { type: 'application/zip', body: 'PK' });
    const file = await attach(task, {
      source: { kind: 'url', ref: { url: `${base}/prices.csv` } }
    });
    assert.equal(file.name, 'prices.csv');
    assert.match(await textOf(task, file), /bolt/);
    const named = await attach(task, {
      name: 'Monthly prices',
      source: { kind: 'url', ref: { url: `${base}/export` } }
    });
    assert.equal(named.name, 'Monthly prices');
    assert.match(
      await textOf(task, named),
      /nut/,
      'the type comes from the document, not the name'
    );
    await assert.rejects(
      attach(task, { source: { kind: 'url', ref: { url: `${base}/logo.zip` } } }),
      { code: 'UNSUPPORTED_TYPE', status: 400 }
    );
  });

  it('accepts a private certificate only for a whitelisted host, and no internal address', async t => {
    const task = await tasks.createTask(ada(), taskInput());
    pages.set('/tls', { body: '<html><body><main><p>INTERNAL-WIKI</p></main></body></html>' });
    await assert.rejects(
      attach(task, { source: { kind: 'url', ref: { url: `${blockedBase}/tls` } } }),
      error => /^SOURCE_/.test(error.code)
    );
    if (!tlsBase) return t.skip('no openssl for the certificate');
    const source = { kind: 'url', ref: { url: `${tlsBase}/tls` } };
    assert.match(await textOf(task, await attach(task, { source })), /INTERNAL-WIKI/);
    harness.setPlatform({
      ssl: { ignoreInvalidCertificates: false, domainWhitelist: ['localhost'] }
    });
    await assert.rejects(attach(task, { source }), error => /^SOURCE_/.test(error.code));
  });

  it('is refused for a chat, for a switched-off kind and for a bad address', async () => {
    const task = await tasks.createTask(ada(), taskInput());
    const source = { kind: 'url', ref: { url: `${base}/news` } };
    await assert.rejects(attach(task, { source }, ada(), { type: 'chat', id: 'chat-1' }), {
      code: 'SOURCE_INVALID'
    });
    await assert.rejects(attach(task, { source: { kind: 'url', ref: { url: 'file:///x' } } }), {
      code: 'SOURCE_INVALID'
    });
    harness.setPlatform({ ...PLATFORM, projects: { kinds: { url: false } } });
    await assert.rejects(attach(task, { source }), { code: 'SOURCE_UNAVAILABLE' });
  });

  it('reads a title from the start of a page only', () => {
    assert.equal(htmlTitle(Buffer.from('<title lang="en">\n A &lt;b&gt;\n B </title>')), 'A <b> B');
    assert.equal(htmlTitle(Buffer.from('<p>none</p>')), '');
    assert.equal(htmlTitle(Buffer.from('<title>never closed')), '');
  });
});

describe('an iHub page as a source of a task', () => {
  it('is read as the user, with the page’s own access rule, and kept fresh', async () => {
    const task = await tasks.createTask(ada(), taskInput());
    const handbook = path.join(ROOT, 'contents', 'pages', 'en', 'handbook.md');
    fsSync.writeFileSync(handbook, '# Handbook\n\nHANDBOOK-V1');
    const file = await attach(task, {
      source: { kind: 'page', ref: { pageId: 'handbook' }, refreshOnRun: true }
    });
    assert.equal(file.name, 'Team handbook.md');
    fsSync.writeFileSync(handbook, '# Handbook\n\nHANDBOOK-V2');
    assert.equal((await refresh(task))[0].status, 'refreshed');
    assert.match(await textOf(task, file), /HANDBOOK-V2/);

    await assert.rejects(attach(task, { source: { kind: 'page', ref: { pageId: 'board' } } }), {
      code: 'SOURCE_FORBIDDEN',
      status: 403
    });
    await assert.rejects(attach(task, { source: { kind: 'page', ref: { pageId: 'nope' } } }), {
      code: 'SOURCE_GONE',
      status: 404
    });
  });

  it('is the file the page is configured with, whatever it is called', async () => {
    const task = await tasks.createTask(ada(), taskInput());
    const dir = path.join(ROOT, 'contents', 'pages', 'en');
    fsSync.writeFileSync(path.join(dir, 'house-rules-2026.md'), 'CONFIGURED-FILE');
    fsSync.writeFileSync(path.join(dir, 'rules.md'), 'NOT-THE-PAGE');
    const file = await attach(task, {
      source: { kind: 'page', ref: { pageId: 'rules', language: 'de' } }
    });
    assert.match(await textOf(task, file), /CONFIGURED-FILE/);
  });
});

describe('a refresh that cannot be stored', () => {
  const attachPage = async body => {
    const task = await tasks.createTask(ada(), taskInput());
    pages.set('/kept', { body });
    const file = await attach(task, {
      source: { kind: 'url', ref: { url: `${base}/kept` }, refreshOnRun: true }
    });
    return { task, file };
  };

  it('keeps the stored version, also when the source goes back to it', async t => {
    const { task, file } = await attachPage('<main><p>FIRST</p></main>');
    pages.set('/kept', { body: '<main><p>SECOND</p></main>' });
    const store = getChatFileRepository();
    const failing = t.mock.method(store.documents, 'put', async () => {
      throw new Error('disk full');
    });
    assert.equal((await refresh(task))[0].status, 'failed');
    failing.mock.restore();
    assert.match(await textOf(task, file), /FIRST/);

    pages.set('/kept', { body: '<main><p>FIRST</p></main>' });
    assert.notEqual((await refresh(task))[0].status, 'failed');
    assert.match(await textOf(task, file), /FIRST/);

    pages.set('/kept', { body: '<main><p>SECOND</p></main>' });
    assert.equal((await refresh(task))[0].status, 'refreshed');
    assert.match(await textOf(task, file), /SECOND/);
  });

  it('puts back the text when a later blob cannot be written', async t => {
    const task = await tasks.createTask(ada(), taskInput());
    const store = getChatFileRepository();
    const scope = scopeOf(task);
    const version = text => ({
      scope,
      ownerId: 'ada',
      name: 'list.txt',
      mimeType: 'text/plain',
      text,
      pageImages: [`data:image/png;base64,${text}`]
    });
    const file = await store.put(version('FIRST'));
    const put = store.blobs.put.bind(store.blobs);
    let calls = 0;
    t.mock.method(store.blobs, 'put', async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('disk full');
      return put(...args);
    });
    await assert.rejects(store.put({ ...version('SECOND'), id: file.id }), /disk full/);
    t.mock.restoreAll();
    assert.match(await textOf(task, file), /FIRST/);
    const stored = await store.getText(scope, file.id);
    assert.deepEqual(stored.pageImages, version('FIRST').pageImages);
  });

  it('does not bring back a file removed while it was fetched', async t => {
    const { task, file } = await attachPage('<main><p>OLD</p></main>');
    pages.set('/kept', { body: '<main><p>NEW</p></main>' });
    const store = getChatFileRepository();
    const list = store.list.bind(store);
    t.mock.method(store, 'list', async scope => {
      const files = await list(scope);
      await store.delete(scope, file.id);
      return files;
    });
    assert.deepEqual(await refresh(task), []);
    t.mock.restoreAll();
    assert.deepEqual(await store.list(scopeOf(task)), []);
  });
});

describe('a project document as a source of a task', () => {
  it('follows the document in its project when it is kept fresh', async () => {
    const user = ada();
    const { project, items } = await newProject(user, 'Prices', { 'List.md': 'PRICE-LIST-2026' });
    const task = await tasks.createTask(user, taskInput());
    const ref = { projectId: project.id, itemId: items['List.md'].id };
    const file = await attach(task, {
      source: { kind: 'project-item', ref, refreshOnRun: true }
    });
    assert.equal(file.source.refreshOnRun, true);
    assert.match(await textOf(task, file), /PRICE-LIST-2026/);

    await getProjectService().updateItem(
      project.id,
      ref.itemId,
      { excludedFromAi: true },
      { user, authorize: () => true }
    );
    const [result] = await refresh(task);
    assert.equal(result.code, 'SOURCE_FORBIDDEN', 'marked Not for AI: not read again');
    // A chat's copy stays a snapshot.
    const other = await newProject(user, 'Other', { 'A.md': 'text' });
    const copy = await attach(
      task,
      {
        source: {
          kind: 'project-item',
          ref: { projectId: other.project.id, itemId: other.items['A.md'].id },
          refreshOnRun: true
        }
      },
      user,
      { type: 'chat', id: 'chat-copy' }
    );
    assert.equal(copy.source.refreshOnRun, undefined);
  });

  it('is refused for someone who may not use the project', async () => {
    const { project, items } = await newProject(ada(), 'Private', { 'A.md': 'secret' });
    const task = await tasks.createTask(grace(), taskInput());
    await assert.rejects(
      attach(
        task,
        {
          source: {
            kind: 'project-item',
            ref: { projectId: project.id, itemId: items['A.md'].id }
          }
        },
        grace()
      ),
      { code: 'SOURCE_GONE' }
    );
  });
});

describe('the projects of a task', () => {
  const issuesOf = async promise => {
    try {
      await promise;
    } catch (error) {
      assert.equal(error.code, 'INVALID_TASK');
      return error.details.issues.map(issue => [issue.field, issue.code]);
    }
    return [];
  };

  it('are reached by every run with the documents they hold then', async () => {
    const user = ada();
    const { project } = await newProject(user, 'Launch', { 'Plan.md': 'LAUNCH-IN-MAY' });
    const task = await tasks.createTask(
      user,
      // A subset of the app's tools does not take the project's own away.
      taskInput({ projectIds: [project.id, project.id], enabledTools: [] })
    );
    assert.deepEqual(task.projectIds, [project.id]);
    await getProjectService().addItem(
      project.id,
      { kind: 'upload', name: 'Later.md', text: 'ADDED-AFTER-THE-TASK' },
      { user, wait: true }
    );
    const { run, request, sent } = await runTask(user, task);
    assert.equal(run.status, 'succeeded');
    const tools = (request.tools || []).map(tool => tool.function?.name);
    assert.ok(
      tools.includes('knowledge_search') || /LAUNCH-IN-MAY/.test(sent),
      `the run reaches the project: ${tools}`
    );
    assert.match(sent, /Launch/);
    assert.match(sent, /ADDED-AFTER-THE-TASK|2 documents/);
    const chat = await getChatRepository().getChat(run.chatId);
    assert.deepEqual(chat.attachedProjectIds, [project.id], 'the run chat goes on with them');
  });

  it('are checked as the owner when they are added, and stay on other edits', async () => {
    const user = ada();
    const { project } = await newProject(user, 'Mine');
    const foreign = await newProject(grace(), 'Not mine');
    assert.deepEqual(
      await issuesOf(tasks.createTask(user, taskInput({ projectIds: [foreign.project.id] }))),
      [['projectIds', 'PROJECT_NOT_AVAILABLE']]
    );
    assert.deepEqual(await issuesOf(tasks.createTask(user, taskInput({ projectIds: 'x' }))), [
      ['projectIds', 'INVALID']
    ]);
    assert.deepEqual(
      await issuesOf(
        tasks.createTask(
          user,
          taskInput({ projectIds: Array.from({ length: 11 }, (_, i) => `prj_${i}`) })
        )
      ),
      [['projectIds', 'TOO_MANY_PROJECTS']]
    );
    const task = await tasks.createTask(user, taskInput({ projectIds: [project.id] }));
    const renamed = await tasks.updateTask(user, task.id, { name: 'Renamed' });
    assert.deepEqual(renamed.projectIds, [project.id]);
    const copy = await tasks.duplicateTask(user, task.id);
    assert.deepEqual(copy.projectIds, [project.id]);
    const cleared = await tasks.updateTask(user, task.id, { projectIds: [] });
    assert.equal(cleared.projectIds, null);
  });

  it('are refused for an app that does not work with them', async () => {
    const user = ada();
    const { project } = await newProject(user, 'For another app');
    configCache.setCacheEntry(
      'config/apps.json',
      APPS.map(app => (app.id === 'digest' ? { ...app, features: { userProjects: false } } : app))
    );
    assert.deepEqual(
      await issuesOf(tasks.createTask(user, taskInput({ projectIds: [project.id] }))),
      [['projectIds', 'PROJECT_NOT_ALLOWED']]
    );
  });

  it('are checked against the new app when the task gets another one', async () => {
    const user = ada();
    const { project } = await newProject(user, 'Moves along');
    const lost = await newProject(user, 'Lost');
    const task = await tasks.createTask(
      user,
      taskInput({ projectIds: [project.id, lost.project.id] })
    );
    await getProjectRepository().delete(lost.project.id);
    configCache.setCacheEntry(
      'config/apps.json',
      APPS.map(app => (app.id === 'plain' ? { ...app, features: { userProjects: false } } : app))
    );
    const move = () => tasks.updateTask(user, task.id, { appId: 'plain', enabledTools: null });
    assert.deepEqual(await issuesOf(move()), [['projectIds', 'PROJECT_NOT_ALLOWED']]);
    configCache.setCacheEntry('config/apps.json', APPS);
    assert.equal((await move()).projectIds.length, 2, 'a lost project does not block the change');
  });

  it('are checked as each user a task set up by an administrator is given to later', async () => {
    const { project } = await newProject(ada(), 'Only for Ada');
    const lookupUser = id => ({
      found: true,
      record: {
        username: id,
        name: id,
        active: true,
        internalGroups: ['users'],
        authMethods: ['local']
      }
    });
    const admin = principal({ id: 'user-admin', name: 'Admin' });
    const assignment = await createAssignment(
      admin,
      { ...taskInput({ projectIds: [project.id] }), userIds: ['user-ada'] },
      { lookupUser }
    );
    await assert.rejects(
      updateAssignment(
        admin,
        assignment.id,
        { userIds: ['user-ada', 'user-grace'] },
        { lookupUser }
      ),
      error => {
        assert.deepEqual(
          error.details.issues.map(issue => [issue.userId, issue.code]),
          [['user-grace', 'PROJECT_NOT_AVAILABLE']]
        );
        return true;
      }
    );
  });

  it('do not stop a run when one is gone: the run is told, the log names none', async () => {
    const user = ada();
    const { project } = await newProject(user, 'SENTINEL-NAME', { 'A.md': 'x' });
    const task = await tasks.createTask(user, taskInput({ projectIds: [project.id] }));
    await getProjectRepository().delete(project.id);
    const records = [];
    const warn = mock.method(logger, 'warn', (...args) => records.push(args));
    let result;
    try {
      result = await runTask(user, task);
    } finally {
      warn.mock.restore();
    }
    assert.equal(result.run.status, 'succeeded');
    assert.match(result.sent, /1 of the projects this scheduled task works with could not be used/);
    const logged = serializeLogRecords(records);
    assert.match(logged, /goes on without projects/);
    assert.ok(!logged.includes('SENTINEL-NAME') && !logged.includes(project.id), logged);
    // The dead project does not lock the task: other fields can still change.
    const renamed = await tasks.updateTask(user, task.id, {
      name: 'Still editable',
      projectIds: [project.id]
    });
    assert.equal(renamed.name, 'Still editable');
  });
});
