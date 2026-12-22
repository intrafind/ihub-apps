// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Files of a schedule an administrator set up for users: one upload reaches
 * every user's task under the same id, a removal leaves none, and a user added
 * later gets the files the others have.
 *
 * Run: node --test server/tests/scheduled-tasks-assignment-files.test.js
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from './helpers/runHandler.js';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-assign-files-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const harness = await import('./helpers/scheduledTaskHarness.js');
const { default: configCache } = await import('../configCache.js');
const { default: registerRoutes } = await import('../routes/admin/scheduleAssignments.js');
const { createAssignment, updateAssignment, deleteAssignment } =
  await import('../services/scheduler/tasks/assignments.js');
const { getScheduledTaskRepository } =
  await import('../services/scheduler/tasks/ScheduledTaskRepository.js');
const { getChatFileRepository } = await import('../services/chatFiles/ChatFileRepository.js');
const { taskFileScope } = await import('../services/chatFiles/taskFiles.js');

const NOW = Date.parse('2026-12-17T10:00:00Z');
const USERS = {
  'user-ada': { username: 'ada', name: 'Ada', active: true, internalGroups: ['users'] },
  'user-bob': { username: 'bob', name: 'Bob', active: true, internalGroups: ['users'] },
  'user-cy': { username: 'cy', name: 'Cy', active: true, internalGroups: ['users'] }
};
for (const record of Object.values(USERS)) record.authMethods = ['local'];
const lookupUser = userId =>
  Object.hasOwn(USERS, userId) ? { found: true, record: USERS[userId] } : { found: false };
const admin = {
  id: 'user-admin',
  username: 'admin',
  name: 'Demo Admin',
  groups: ['admins'],
  permissions: { adminAccess: true }
};

function captureRoutes(register) {
  const routes = [];
  const record =
    method =>
    (routePath, ...handlers) =>
      routes.push({ method, routePath, handlers });
  register({
    get: record('get'),
    post: record('post'),
    put: record('put'),
    patch: record('patch'),
    delete: record('delete'),
    use: () => {}
  });
  return routes;
}
const routes = captureRoutes(registerRoutes);

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.send = value => {
    res.body = value;
    return res;
  };
  res.end = () => res;
  res.setHeader = (name, value) => {
    res.headers[name] = value;
    return res;
  };
  return res;
}

async function call(method, suffix, { params = {}, body = {} } = {}) {
  const found = routes.find(r => r.method === method && r.routePath.endsWith(suffix));
  assert.ok(found, `${method.toUpperCase()} ${suffix} must be registered`);
  const req = {
    params,
    body,
    query: {},
    headers: {},
    user: admin,
    ip: '127.0.0.1',
    originalUrl: '/x',
    get: () => undefined
  };
  const res = makeResponse();
  await runHandler(found.handlers[found.handlers.length - 1], req, res);
  return res;
}

const create = userIds =>
  createAssignment(
    admin,
    {
      name: 'Morning digest',
      instructions: 'Summarize what happened yesterday.',
      appId: 'plain',
      schedule: harness.DAILY,
      userIds
    },
    { lookupUser, now: NOW }
  );

async function filesOf(taskId) {
  return getChatFileRepository().list(taskFileScope(taskId));
}

async function clearTasks() {
  const repository = getScheduledTaskRepository();
  for await (const task of repository.scanTasks()) await repository.deleteTask(task.id);
}

before(() => harness.setupHarness());
after(async () => {
  await harness.teardownHarness();
  fsSync.rmSync(ROOT, { recursive: true, force: true });
});
beforeEach(() => clearTasks());

describe('files of an assigned schedule', () => {
  it('stores an upload in every user’s task under one id, lists it and removes it', async () => {
    const assignment = await create(['user-ada', 'user-bob']);
    const params = { assignmentId: assignment.id };

    const created = await call('post', '/:assignmentId/files', {
      params,
      body: { name: 'brief.md', mimeType: 'text/markdown', text: '# Brief\n\nMention the roadmap.' }
    });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    assert.equal(
      created.headers.Location,
      `/api/admin/schedule-assignments/${assignment.id}/files/${created.body.id}`
    );
    for (const entry of assignment.users) {
      const files = await filesOf(entry.taskId);
      assert.deepEqual(
        files.map(f => [f.id, f.name]),
        [[created.body.id, 'brief.md']],
        entry.userId
      );
      const text = await getChatFileRepository().getText(
        taskFileScope(entry.taskId),
        created.body.id
      );
      assert.match(text.text, /roadmap/);
    }

    const listed = await call('get', '/:assignmentId/files', { params });
    assert.deepEqual(
      listed.body.items.map(f => f.name),
      ['brief.md']
    );
    assert.equal(listed.body.nextCursor, null);

    const removed = await call('delete', '/:assignmentId/files/:fileId', {
      params: { ...params, fileId: created.body.id }
    });
    assert.equal(removed.statusCode, 204);
    for (const entry of assignment.users) assert.equal((await filesOf(entry.taskId)).length, 0);
    const again = await call('delete', '/:assignmentId/files/:fileId', {
      params: { ...params, fileId: created.body.id }
    });
    assert.equal(again.statusCode, 404);
  });

  it('gives a user added later the files the others have', async () => {
    const assignment = await create(['user-ada', 'user-bob']);
    const created = await call('post', '/:assignmentId/files', {
      params: { assignmentId: assignment.id },
      body: { name: 'a.txt', text: 'shared plan' }
    });
    assert.equal(created.statusCode, 201);

    const result = await updateAssignment(
      admin,
      assignment.id,
      { userIds: ['user-bob', 'user-cy'] },
      { lookupUser, now: NOW + 1000 }
    );
    const cy = result.assignment.users.find(u => u.userId === 'user-cy');
    assert.deepEqual(
      (await filesOf(cy.taskId)).map(f => f.id),
      [created.body.id]
    );
    // Ada left: her task and its files are gone.
    const ada = assignment.users.find(u => u.userId === 'user-ada');
    assert.equal((await filesOf(ada.taskId)).length, 0);
  });

  it('stores a file for nobody when one user’s copy fails', async () => {
    const assignment = await create(['user-ada', 'user-bob', 'user-cy']);
    const repository = getChatFileRepository();
    const put = repository.put.bind(repository);
    const cyTask = assignment.users.find(u => u.userId === 'user-cy').taskId;
    repository.put = async (scope, input) => {
      if (scope.id === cyTask) {
        const error = new Error('quota');
        error.code = 'QUOTA_CHAT_FILES';
        error.status = 413;
        throw error;
      }
      return put(scope, input);
    };
    try {
      const res = await call('post', '/:assignmentId/files', {
        params: { assignmentId: assignment.id },
        body: { name: 'a.txt', text: 'x' }
      });
      assert.notEqual(res.statusCode, 201);
    } finally {
      repository.put = put;
    }
    for (const entry of assignment.users) assert.equal((await filesOf(entry.taskId)).length, 0);
  });

  it('gives no user an iHub page they may not open themselves', async () => {
    fsSync.mkdirSync(path.join(ROOT, 'contents', 'pages', 'en'), { recursive: true });
    fsSync.writeFileSync(path.join(ROOT, 'contents', 'pages', 'en', 'salaries.md'), 'SALARIES');
    const page = allowedGroups => ({
      pages: {
        salaries: { title: 'Salaries', allowedGroups, filePath: { en: 'pages/en/salaries.md' } }
      }
    });
    configCache.setCacheEntry('config/ui.json', page(['admins']));
    const assignment = await create(['user-ada', 'user-bob']);
    const params = { assignmentId: assignment.id };
    const body = { source: { kind: 'page', ref: { pageId: 'salaries' }, refreshOnRun: true } };

    const refused = await call('post', '/:assignmentId/files', { params, body });
    assert.equal(refused.statusCode, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'PAGE_NOT_ACCESSIBLE');
    for (const entry of assignment.users) assert.equal((await filesOf(entry.taskId)).length, 0);

    // Open to the users now; later only to a group that Cy is not in.
    configCache.setCacheEntry('config/ui.json', page(['admins', 'users']));
    const added = await call('post', '/:assignmentId/files', { params, body });
    assert.equal(added.statusCode, 201, JSON.stringify(added.body));
    configCache.setCacheEntry('config/ui.json', page(['admins']));
    await assert.rejects(
      updateAssignment(
        admin,
        assignment.id,
        { userIds: ['user-ada', 'user-bob', 'user-cy'] },
        { lookupUser, now: NOW + 1000 }
      ),
      error => {
        assert.deepEqual(
          error.details.issues.map(issue => [issue.userId, issue.code]),
          [['user-cy', 'PAGE_NOT_ACCESSIBLE']]
        );
        return true;
      }
    );
  });

  it('is not found for an unknown assignment', async () => {
    const res = await call('get', '/:assignmentId/files', {
      params: { assignmentId: 'sa-00000000-0000-4000-8000-000000000000' }
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, 'ASSIGNMENT_NOT_FOUND');
  });

  it('deletes the files with the assignment', async () => {
    const assignment = await create(['user-ada']);
    await call('post', '/:assignmentId/files', {
      params: { assignmentId: assignment.id },
      body: { name: 'a.txt', text: 'x' }
    });
    await deleteAssignment(assignment.id);
    assert.equal((await filesOf(assignment.users[0].taskId)).length, 0);
  });
});
