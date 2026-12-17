// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Schedules an administrator sets up for users: one task per user, owned by
 * and run as that user, checked as that user, changed only by an
 * administrator, and left by the user who deletes it.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUPS,
  principal,
  setupHarness,
  taskInput,
  teardownHarness
} from './helpers/scheduledTaskHarness.js';
import {
  createAssignment,
  deleteAssignment,
  getAssignment,
  listAssignments,
  setAssignmentStatus,
  targetOwnerSnapshot,
  updateAssignment
} from '../services/scheduler/tasks/assignments.js';
import {
  createTask,
  deleteTask,
  listTasks,
  requestRun,
  setTaskStatus,
  toPublicTask,
  updateTask
} from '../services/scheduler/tasks/taskService.js';
import { getScheduledTaskRepository } from '../services/scheduler/tasks/ScheduledTaskRepository.js';
import { resolveOwnerPrincipal } from '../services/scheduler/tasks/ownerPrincipal.js';
import { updateScheduledTask } from '../tools/scheduledTaskTools.js';
import configCache from '../configCache.js';

const NOW = Date.parse('2026-12-17T10:00:00Z');
const DAILY = { type: 'daily', time: '08:00', timezone: 'Europe/Berlin' };

const USERS = {
  'user-ada': {
    username: 'ada',
    name: 'Ada',
    email: 'ada@example.com',
    active: true,
    authMethods: ['local'],
    internalGroups: ['users']
  },
  'user-bob': {
    username: 'bob',
    name: 'Bob',
    active: true,
    authMethods: ['local'],
    internalGroups: ['users']
  },
  'user-off': {
    username: 'off',
    name: 'Off',
    active: false,
    authMethods: ['local'],
    internalGroups: ['users']
  },
  'user-notasks': {
    username: 'nt',
    name: 'No Tasks',
    active: true,
    authMethods: ['local'],
    internalGroups: ['noTasks']
  },
  'user-oidc': {
    username: 'olga',
    name: 'Olga',
    active: true,
    authMethods: ['oidc'],
    oidcData: { provider: 'corp' },
    internalGroups: ['users'],
    lastActiveDate: '2026-12-16'
  }
};

const lookupUser = userId =>
  Object.hasOwn(USERS, userId) ? { found: true, record: USERS[userId] } : { found: false };

const admin = { id: 'user-admin', username: 'admin', name: 'Demo Admin', groups: ['admins'] };

const definition = (overrides = {}) => ({
  name: 'Morning digest',
  instructions: 'Summarize what happened yesterday.',
  appId: 'plain',
  schedule: DAILY,
  ...overrides
});

const create = (userIds, overrides) =>
  createAssignment(admin, { ...definition(overrides), userIds }, { lookupUser, now: NOW });

const asUser = id =>
  principal({ id, name: USERS[id].name, authMode: 'local', groups: USERS[id].internalGroups });

async function clearTasks() {
  const repository = getScheduledTaskRepository();
  for await (const task of repository.scanTasks()) await repository.deleteTask(task.id);
}

before(() => setupHarness());
after(() => teardownHarness());
beforeEach(() => clearTasks());

describe('createAssignment', () => {
  it('gives every user a task of their own, owned by and run as them', async () => {
    const assignment = await create(['user-ada', 'user-bob']);

    assert.match(assignment.id, /^sa-/);
    assert.deepEqual(
      assignment.users.map(u => u.userId),
      ['user-ada', 'user-bob']
    );
    assert.equal(assignment.createdBy.username, 'admin');
    const repository = getScheduledTaskRepository();
    for (const entry of assignment.users) {
      const task = await repository.getTask(entry.taskId);
      assert.equal(task.ownerId, entry.userId);
      assert.equal(task.owner.userId, entry.userId);
      assert.equal(task.createdVia, 'admin');
      assert.equal(task.managed.assignmentId, assignment.id);
      assert.equal(task.status, 'active');
      // The run acts as the user, never as the administrator.
      const runAs = resolveOwnerPrincipal(task, {
        platform: configCache.getPlatform(),
        lookupUser
      });
      assert.equal(runAs.ok, true);
      assert.equal(runAs.user.id, entry.userId);
      assert.ok(!runAs.user.groups.includes('admins'));
    }
    const adaTasks = await listTasks(asUser('user-ada'));
    assert.equal(adaTasks.length, 1);
    assert.equal(adaTasks[0].managed.createdBy.name, 'Demo Admin');
    // The owner sees the administrator's name, not their id.
    assert.equal(adaTasks[0].managed.createdBy.id, undefined);
  });

  it('checks every field as each user and creates nothing when one fails', async () => {
    await assert.rejects(
      create(['user-ada', 'user-notasks', 'user-off', 'user-ghost'], { appId: 'plain' }),
      error => {
        assert.equal(error.code, 'INVALID_TASK');
        const byUser = Object.fromEntries(
          error.details.issues.map(issue => [issue.userId, issue.code])
        );
        assert.equal(byUser['user-off'], 'USER_INACTIVE');
        assert.equal(byUser['user-ghost'], 'USER_NOT_FOUND');
        assert.equal(byUser['user-notasks'], 'PERMISSION_DENIED');
        assert.equal(byUser['user-ada'], undefined);
        return true;
      }
    );
    assert.equal((await listAssignments()).length, 0);
  });

  it('refuses an app the user’s groups do not grant, even though the admin has it', async () => {
    configCache.setCacheEntry('config/groups.json', {
      groups: {
        users: {
          id: 'users',
          permissions: { apps: ['digest'], models: ['*'], prompts: [], scheduledTasks: true }
        },
        noTasks: { id: 'noTasks', permissions: { apps: ['digest'], models: ['*'], prompts: [] } }
      }
    });
    try {
      await assert.rejects(create(['user-ada'], { appId: 'plain' }), error => {
        assert.equal(error.details.issues[0].code, 'APP_NOT_ACCESSIBLE');
        assert.equal(error.details.issues[0].userId, 'user-ada');
        return true;
      });
    } finally {
      configCache.setCacheEntry('config/groups.json', GROUPS);
    }
  });

  it('checks the integration scopes the admin chose, as each user', async () => {
    await assert.rejects(create(['user-ada'], { integrationScopes: 'contracts' }), error => {
      assert.equal(error.code, 'INVALID_TASK');
      const issue = error.details.issues.find(i => i.field === 'integrationScopes');
      assert.equal(issue?.code, 'INVALID');
      assert.equal(issue.userId, 'user-ada');
      return true;
    });
    const assignment = await create(['user-ada'], { integrationScopes: {} });
    const task = await getScheduledTaskRepository().getTask(assignment.users[0].taskId);
    assert.equal(task.integrationScopes, null);
  });

  it('removes the copies already written when one cannot be written', async () => {
    const repository = getScheduledTaskRepository();
    const createTaskOriginal = repository.createTask.bind(repository);
    repository.createTask = async task => {
      if (task.ownerId === 'user-bob') throw Object.assign(new Error('disk full'), { code: 'EIO' });
      return createTaskOriginal(task);
    };
    try {
      await assert.rejects(create(['user-ada', 'user-bob']), { code: 'EIO' });
    } finally {
      repository.createTask = createTaskOriginal;
    }
    assert.equal((await listAssignments()).length, 0);
    assert.equal((await listTasks(asUser('user-ada'))).length, 0);
  });

  it('refuses a list without users or with a malformed id', async () => {
    await assert.rejects(create([]), { code: 'INVALID_BODY' });
    await assert.rejects(create(['__proto__']), { code: 'INVALID_BODY' });
    await assert.rejects(create([{ id: 'x' }]), { code: 'INVALID_BODY' });
  });

  it('does not count against the user’s own task limit', async () => {
    const platform = configCache.getPlatform();
    configCache.setCacheEntry('config/platform.json', {
      ...platform,
      scheduledTasks: { ...platform.scheduledTasks, maxTasksPerUser: 1 }
    });
    try {
      await create(['user-ada']);
      await create(['user-ada']);
      const own = await createTask(asUser('user-ada'), taskInput({ name: 'mine' }));
      assert.equal(own.ownerId, 'user-ada');
    } finally {
      configCache.setCacheEntry('config/platform.json', platform);
    }
  });
});

describe('targetOwnerSnapshot', () => {
  it('takes a provider user’s groups assigned in iHub, dated their last activity', () => {
    const result = targetOwnerSnapshot('user-oidc', {
      platform: {},
      identityMode: 'default',
      now: NOW,
      lookupUser
    });
    assert.equal(result.ok, true);
    assert.equal(result.owner.authMode, 'oidc');
    assert.equal(result.owner.provider, 'corp');
    assert.ok(result.owner.groups.includes('users'));
    assert.equal(result.owner.capturedAt, '2026-12-16T00:00:00.000Z');
    assert.equal(result.owner.recorded, true);
  });

  it('dates a provider user never seen at the epoch, so the task waits for a sign-in', () => {
    const result = targetOwnerSnapshot('x', {
      platform: {},
      identityMode: 'default',
      now: NOW,
      lookupUser: () => ({ found: true, record: { active: true, authMethods: ['proxy'] } })
    });
    assert.equal(result.owner.capturedAt, new Date(0).toISOString());
  });
});

describe('the owner of an assigned task', () => {
  it('can pause, resume, run and delete it, but not change it', async () => {
    const assignment = await create(['user-ada']);
    const taskId = assignment.users[0].taskId;
    const ada = asUser('user-ada');

    await assert.rejects(updateTask(ada, taskId, { instructions: 'Something else' }), {
      code: 'TASK_MANAGED'
    });
    assert.equal((await setTaskStatus(ada, taskId, 'paused')).status, 'paused');
    assert.equal((await setTaskStatus(ada, taskId, 'active')).status, 'active');
    const run = await requestRun(ada, taskId);
    assert.equal(run.status, 'queued');
    await getScheduledTaskRepository().mutateTask(taskId, stored => {
      stored.activeRun = null;
      return stored;
    });
    await deleteTask(ada, taskId);
    // Deleting it is how the user leaves the assignment.
    await assert.rejects(getAssignment(assignment.id), { code: 'ASSIGNMENT_NOT_FOUND' });
  });

  it('is not offered as a change in chat, but can still be paused there', async () => {
    const assignment = await create(['user-ada']);
    const taskId = assignment.users[0].taskId;
    const ada = asUser('user-ada');

    const proposed = await updateScheduledTask({
      user: ada,
      taskId,
      schedule: { type: 'weekly', time: '08:00', days: ['mon'], timezone: 'Europe/Berlin' }
    });
    assert.equal(proposed.error, true);
    assert.equal(proposed.code, 'TASK_MANAGED');
    const paused = await updateScheduledTask({ user: ada, taskId, status: 'paused' });
    assert.equal(paused.taskStatus, 'paused');
  });

  it('cannot see another user’s task of the same assignment', async () => {
    const assignment = await create(['user-ada', 'user-bob']);
    const bobTask = assignment.users.find(u => u.userId === 'user-bob').taskId;
    await assert.rejects(setTaskStatus(asUser('user-ada'), bobTask, 'paused'), {
      code: 'TASK_NOT_FOUND'
    });
  });
});

describe('updateAssignment', () => {
  it('changes every user’s task and records who changed it', async () => {
    const assignment = await create(['user-ada', 'user-bob']);
    const other = { id: 'user-admin2', username: 'admin2', name: 'Second Admin' };

    const result = await updateAssignment(
      other,
      assignment.id,
      { instructions: 'Better instructions.' },
      { lookupUser, now: NOW + 1000 }
    );

    assert.equal(result.updated, 2);
    assert.equal(result.assignment.instructions, 'Better instructions.');
    assert.equal(result.assignment.updatedBy.username, 'admin2');
    assert.equal(result.assignment.createdBy.username, 'admin');
    for (const entry of result.assignment.users) {
      const task = await getScheduledTaskRepository().getTask(entry.taskId);
      assert.equal(task.instructions, 'Better instructions.');
      assert.equal(task.name, 'Morning digest');
    }
  });

  it('adds and removes users', async () => {
    const assignment = await create(['user-ada', 'user-bob']);
    const bobTask = assignment.users.find(u => u.userId === 'user-bob').taskId;

    const result = await updateAssignment(
      admin,
      assignment.id,
      { userIds: ['user-ada', 'user-oidc'] },
      { lookupUser, now: NOW + 1000 }
    );

    assert.equal(result.added, 1);
    assert.equal(result.removed, 1);
    assert.deepEqual(result.assignment.users.map(u => u.userId).sort(), ['user-ada', 'user-oidc']);
    assert.equal(await getScheduledTaskRepository().getTask(bobTask), null);
    const olga = result.assignment.users.find(u => u.userId === 'user-oidc');
    const task = await getScheduledTaskRepository().getTask(olga.taskId);
    assert.equal(task.instructions, 'Summarize what happened yesterday.');
    assert.equal(task.managed.createdBy.username, 'admin');
  });

  it('keeps a pause the owner chose', async () => {
    const assignment = await create(['user-ada']);
    const taskId = assignment.users[0].taskId;
    await setTaskStatus(asUser('user-ada'), taskId, 'paused');

    await updateAssignment(admin, assignment.id, { name: 'Renamed' }, { lookupUser });

    const task = await getScheduledTaskRepository().getTask(taskId);
    assert.equal(task.status, 'paused');
    assert.equal(task.statusReason.code, 'PAUSED_BY_OWNER');
    assert.equal(task.name, 'Renamed');
  });

  it('is not found for an unknown id', async () => {
    await assert.rejects(
      updateAssignment(admin, 'sa-00000000-0000-0000-0000-000000000000', {}, { lookupUser }),
      { code: 'ASSIGNMENT_NOT_FOUND' }
    );
    await assert.rejects(getAssignment('st-nope'), { code: 'ASSIGNMENT_NOT_FOUND' });
  });
});

describe('setAssignmentStatus', () => {
  it('pauses every active task and resumes only those an admin paused', async () => {
    const assignment = await create(['user-ada', 'user-bob']);
    const adaTask = assignment.users.find(u => u.userId === 'user-ada').taskId;
    await setTaskStatus(asUser('user-ada'), adaTask, 'paused');

    const paused = await setAssignmentStatus(admin, assignment.id, 'paused');
    assert.equal(paused.changed, 1);
    const resumed = await setAssignmentStatus(admin, assignment.id, 'active');
    assert.equal(resumed.changed, 1);

    const repository = getScheduledTaskRepository();
    assert.equal((await repository.getTask(adaTask)).status, 'paused');
    const bobTask = assignment.users.find(u => u.userId === 'user-bob').taskId;
    assert.equal((await repository.getTask(bobTask)).status, 'active');
  });
});

describe('deleteAssignment', () => {
  it('removes every user’s task and nothing else', async () => {
    const assignment = await create(['user-ada', 'user-bob']);
    const own = await createTask(asUser('user-ada'), taskInput({ name: 'mine' }));

    const result = await deleteAssignment(assignment.id);

    assert.equal(result.deleted, 2);
    assert.equal((await listAssignments()).length, 0);
    assert.equal((await getScheduledTaskRepository().getTask(own.id)).name, 'mine');
  });
});

describe('toPublicTask', () => {
  it('leaves `managed` out of a task the user saved', async () => {
    const own = await createTask(asUser('user-ada'), taskInput({ name: 'mine' }));
    assert.equal(Object.hasOwn(toPublicTask(own), 'managed'), false);
  });
});
