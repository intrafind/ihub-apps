// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The first sign-in of a day stores the day apart from users.json, every reader
 * still sees the right one, and changes of users.json that arrive together share
 * a write.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';

const contentsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-user-activity-'));
process.env.CONTENTS_DIR = contentsDir;

const { bootstrapStorage, getStorage, shutdownStorageBootstrap } =
  await import('../storage/bootstrap.js');
const { forgetUserActivity, laterDay, loadActivityDays, noteUserActivity } =
  await import('../services/userActivity.js');
const { createOrUpdateExternalUser, loadUsersFresh, updateUsersFile } =
  await import('../utils/userManager.js');
const { targetOwnerSnapshot } = await import('../services/scheduler/tasks/assignments.js');
const { default: configCache } = await import('../configCache.js');

const TODAY = new Date().toISOString().split('T')[0];
const USERS_FILE = path.join(contentsDir, 'config', 'users.json');
const stored = () => JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')).users;
const fileVersion = () => fs.statSync(USERS_FILE).ino;

const record = id => ({
  id: `user_${id}`,
  username: id,
  email: `${id}@corp.example`,
  name: id,
  internalGroups: [],
  active: true,
  authMethods: ['proxy'],
  proxyData: { subject: id, provider: 'proxy', lastProvider: 'proxy' },
  lastActiveDate: '2000-01-01'
});
const login = id => ({
  id,
  username: id,
  name: id,
  email: `${id}@corp.example`,
  provider: 'proxy',
  authMethod: 'proxy'
});
const PEOPLE = Array.from({ length: 100 }, (_, i) => `person${i}`);

before(async () => {
  fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
  await bootstrapStorage({ storage: { provider: 'filesystem' } });
});

beforeEach(async () => {
  fs.rmSync(path.join(contentsDir, 'data', 'user-activity'), { recursive: true, force: true });
  fs.writeFileSync(
    USERS_FILE,
    JSON.stringify({
      users: Object.fromEntries(PEOPLE.map(id => [`user_${id}`, record(id)])),
      metadata: { version: '2.0.0' }
    })
  );
  configCache.cache?.delete?.('config/users.json');
  await loadUsersFresh(USERS_FILE);
});

after(async () => {
  await shutdownStorageBootstrap();
  fs.rmSync(contentsDir, { recursive: true, force: true });
});

describe('the last active day of a user', () => {
  it('is stored for everybody of a sign-in wave without writing users.json', async () => {
    const version = fileVersion();
    // Each twice: a page sends several requests at once.
    const users = await Promise.all(
      [...PEOPLE, ...PEOPLE].map(id => createOrUpdateExternalUser(login(id), USERS_FILE))
    );

    assert.ok(users.every(user => user.lastActiveDate === TODAY));
    assert.equal(fileVersion(), version);
    const days = await loadActivityDays();
    assert.equal(days.size, PEOPLE.length);
    assert.ok([...days.values()].every(day => day === TODAY));
  });

  it('never moves back', async () => {
    await noteUserActivity('back', '2026-12-24');
    await noteUserActivity('back', '2026-12-23');
    assert.equal((await loadActivityDays()).get('back'), '2026-12-24');
    assert.equal(laterDay('2026-12-24', '2026-12-23'), '2026-12-24');
    assert.equal(laterDay(null, '2026-12-23'), '2026-12-23');
    assert.equal(laterDay(undefined, null), undefined);
  });

  it('goes to users.json when the store cannot take it', async t => {
    t.mock.method(getStorage().locks, 'withLock', () => Promise.reject(new Error('disk full')));
    await createOrUpdateExternalUser(login('person7'), USERS_FILE);
    assert.equal(stored().user_person7.lastActiveDate, TODAY);
  });

  it('is forgotten with the user, and only theirs', async () => {
    await Promise.all(PEOPLE.map(id => noteUserActivity(id, '2026-12-22')));
    assert.equal(await forgetUserActivity('person1'), true);
    assert.equal(await forgetUserActivity('person1'), false);
    const days = await loadActivityDays();
    assert.equal(days.has('person1'), false);
    assert.equal(days.size, PEOPLE.length - 1);
  });

  it('dates the owner of an assigned task', () => {
    const at = activeDay =>
      targetOwnerSnapshot('user_person1', {
        platform: {},
        identityMode: 'default',
        now: Date.parse('2026-12-29T12:00:00.000Z'),
        activeDay,
        lookupUser: () => ({ found: true, record: record('person1') })
      }).owner.capturedAt;
    assert.equal(at('2026-12-24'), '2026-12-24T00:00:00.000Z');
    assert.equal(at(undefined), '2000-01-01T00:00:00.000Z');
  });
});

describe('the admin user list', () => {
  it('shows the later of the stored day and the one on the record', async () => {
    const { default: registerAdminAuthRoutes } = await import('../routes/admin/auth.js');
    // The handler alone: who may call it is tested elsewhere.
    let handler;
    const route = (url, ...handlers) => {
      if (url.endsWith('/api/admin/auth/users')) handler = handlers.at(-1);
    };
    registerAdminAuthRoutes({ get: route, post() {}, put() {}, patch() {}, delete() {} });
    const app = express();
    app.get('/users', handler);

    await createOrUpdateExternalUser(login('person3'), USERS_FILE);
    const { body } = await request(app).get('/users');
    assert.equal(body.users.user_person3.lastActiveDate, TODAY);
    assert.equal(body.users.user_person4.lastActiveDate, '2000-01-01');
  });
});

describe('changes of users.json that arrive together', () => {
  const add = id => usersConfig => {
    usersConfig.users[id] = { id };
  };

  it('share a write, and each is on disk when its caller goes on', async t => {
    const { default: configStore } = await import('../services/config/ConfigStore.js');
    const writes = t.mock.method(configStore, 'updateJson');
    await Promise.all(
      Array.from({ length: 50 }, async (_, i) => {
        assert.equal(await updateUsersFile(USERS_FILE, add(`new${i}`)), true);
        assert.ok(stored()[`new${i}`]);
      })
    );
    assert.ok(writes.mock.callCount() <= 2, `${writes.mock.callCount()} writes`);
  });

  it('one that fails or changes nothing does not affect the others', async () => {
    const results = await Promise.allSettled([
      updateUsersFile(USERS_FILE, add('a')),
      updateUsersFile(USERS_FILE, () => {
        throw new Error('refused');
      }),
      updateUsersFile(USERS_FILE, () => false),
      updateUsersFile(USERS_FILE, add('b'))
    ]);
    assert.deepEqual(
      results.map(result => result.value ?? result.reason.message),
      [true, 'refused', false, true]
    );
    assert.ok(stored().a && stored().b);
  });

  it('a new account is stored with its groups in one write', async () => {
    const user = await createOrUpdateExternalUser(login('fresh'), USERS_FILE, {
      grantedGroups: ['users', 'authenticated', 'users']
    });
    assert.deepEqual(stored()[user.id].groupSnapshot.groups, ['authenticated', 'users']);
    assert.equal(stored()[user.id].lastActiveDate, TODAY);
  });
});
