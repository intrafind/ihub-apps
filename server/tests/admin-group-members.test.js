// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Managing the members of a group from the group's side.
 *
 * - GET lists the users whose `internalGroups` contain the group.
 * - POST adds users (all or none), is idempotent for current members.
 * - DELETE removes one and keeps the "an administrator can still sign in" rule.
 *
 * Real ConfigStore on a temporary contents directory, real adminAuth.
 * Native-ESM jest.
 */

import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const state = { rootDir: os.tmpdir(), refreshes: [], audit: [], queries: [] };

jest.unstable_mockModule('../pathUtils.js', () => ({ getRootDir: () => state.rootDir }));
jest.unstable_mockModule('../storage/bootstrap.js', () => ({
  getStorage: () => null,
  readFacet: () => null,
  isStorageReady: () => false
}));
jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => ({}),
    get: () => null,
    getGroups: () => null,
    refreshCacheEntry: async key => {
      state.refreshes.push(key);
    },
    setCacheEntry: () => undefined
  }
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAuditDurably: async () => {},
  logAudit: async entry => {
    state.audit.push(entry);
  },
  queryAuditLog: async query => {
    state.queries.push(query);
    return {
      total: 3,
      entries: [
        {
          ts: '2026-12-27T08:00:00Z',
          actor: { id: 'g', username: 'gwen', displayName: 'Gwen' },
          action: query.action || 'update',
          resource: 'chat',
          resourceId: 'chat-1',
          summary: "Read another person's chat",
          ip: '10.0.0.1',
          requestId: 'r-1'
        }
      ]
    };
  }
}));

const { default: registerAdminGroupMemberRoutes } = await import('../routes/admin/groupMembers.js');
const { default: registerAdminGovernanceRoutes } = await import('../routes/admin/governance.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const ADMIN = { id: 'a', username: 'a', groups: ['admins'], authMode: 'local', isAdmin: true };

const GROUPS = {
  groups: {
    admins: { id: 'admins', name: 'Admins', permissions: { adminAccess: true } },
    team: { id: 'team', name: 'Team', permissions: {} }
  },
  metadata: {}
};

const USERS = {
  users: {
    a: {
      id: 'a',
      username: 'a',
      active: true,
      authMethods: ['local'],
      passwordHash: 'secret-hash',
      internalGroups: ['admins']
    },
    b: {
      id: 'b',
      username: 'bob',
      name: 'Bob',
      email: 'bob@example.com',
      active: true,
      authMethods: ['local'],
      passwordHash: 'h',
      internalGroups: ['team']
    },
    c: {
      id: 'c',
      username: 'carol',
      name: 'Carol',
      active: false,
      authMethods: ['oidc'],
      internalGroups: []
    }
  },
  metadata: {}
};

const file = name => path.join(state.rootDir, 'contents', 'config', name);
const writeConfig = (name, data) => fs.writeFile(file(name), JSON.stringify(data, null, 2));
const readUsers = async () => JSON.parse(await fs.readFile(file('users.json'), 'utf8'));

function appFor(user = ADMIN) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = user;
    next();
  });
  registerAdminGroupMemberRoutes(app);
  registerAdminGovernanceRoutes(app);
  app.use(errorHandler);
  return app;
}

const list = id => request(appFor()).get(`/api/admin/groups/${id}/members`);
const add = (id, body) => request(appFor()).post(`/api/admin/groups/${id}/members`).send(body);
const remove = (id, userId) =>
  request(appFor()).delete(`/api/admin/groups/${id}/members/${userId}`);

beforeEach(async () => {
  state.rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-group-members-'));
  state.refreshes = [];
  state.audit = [];
  state.queries = [];
  await fs.mkdir(path.join(state.rootDir, 'contents', 'config'), { recursive: true });
  await writeConfig('groups.json', GROUPS);
  await writeConfig('platform.json', { localAuth: { enabled: true } });
  await writeConfig('users.json', USERS);
});

afterEach(async () => {
  await fs.rm(state.rootDir, { recursive: true, force: true });
});

describe('GET /api/admin/groups/:groupId/members', () => {
  test('lists the members without any credential', async () => {
    const res = await list('team');

    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      {
        id: 'b',
        username: 'bob',
        name: 'Bob',
        email: 'bob@example.com',
        active: true,
        authMethods: ['local']
      }
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/hash/i);
  });

  test('a group without members is an empty list', async () => {
    await writeConfig('groups.json', {
      ...GROUPS,
      groups: { ...GROUPS.groups, empty: { id: 'empty', name: 'Empty', permissions: {} } }
    });

    const res = await list('empty');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
  });

  test('an unknown group is 404', async () => {
    const res = await list('nope');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});

describe('POST /api/admin/groups/:groupId/members', () => {
  test('adds the users, answers 201 with Location and refreshes the cache', async () => {
    const res = await add('team', { userIds: ['a', 'c'] });

    expect(res.status).toBe(201);
    expect(res.headers.location).toMatch(/\/api\/admin\/groups\/team\/members$/);
    expect(res.body.items.map(m => m.id)).toEqual(['a', 'c']);
    const users = (await readUsers()).users;
    expect(users.a.internalGroups).toEqual(['admins', 'team']);
    expect(users.c.internalGroups).toEqual(['team']);
    expect(users.a.passwordHash).toBe('secret-hash');
    expect(state.refreshes).toContain('config/users.json');
  });

  test('a current member is left alone and not reported as added', async () => {
    const res = await add('team', { userIds: ['b', 'c'] });

    expect(res.status).toBe(201);
    expect(res.body.items.map(m => m.id)).toEqual(['c']);
    expect((await readUsers()).users.b.internalGroups).toEqual(['team']);
  });

  test('one unknown user adds nobody', async () => {
    const before = JSON.stringify(await readUsers());

    const res = await add('team', { userIds: ['c', 'ghost'] });

    expect(res.status).toBe(404);
    expect(res.body.details).toEqual({ userIds: ['ghost'] });
    expect(JSON.stringify(await readUsers())).toBe(before);
  });

  test.each([[{}], [{ userIds: [] }], [{ userIds: 'c' }], [{ userIds: [1] }]])(
    'rejects the body %j with 400',
    async body => {
      const res = await add('team', body);

      expect(res.status).toBe(400);
    }
  );

  test('an unknown group is 404', async () => {
    const res = await add('nope', { userIds: ['c'] });

    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/admin/groups/:groupId/members/:userId', () => {
  test('removes the group from the user and answers 204', async () => {
    const res = await remove('team', 'b');

    expect(res.status).toBe(204);
    expect((await readUsers()).users.b.internalGroups).toEqual([]);
    expect(state.refreshes).toContain('config/users.json');
  });

  test('a user who is not a member is 404', async () => {
    const res = await remove('team', 'c');

    expect(res.status).toBe(404);
  });

  test('an unknown user is 404', async () => {
    const res = await remove('team', 'ghost');

    expect(res.status).toBe(404);
  });

  test('the last administrator cannot be removed from the admin group', async () => {
    const before = JSON.stringify(await readUsers());

    // `b` is not the caller, so this is LAST_ADMIN rather than SELF_LOCKOUT.
    await writeConfig('users.json', {
      ...USERS,
      users: {
        ...USERS.users,
        a: { ...USERS.users.a, internalGroups: [] },
        b: { ...USERS.users.b, internalGroups: ['admins'] }
      }
    });

    const res = await remove('admins', 'b');

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('LAST_ADMIN');
    expect(before).not.toBe('');
    expect((await readUsers()).users.b.internalGroups).toEqual(['admins']);
  });

  test('an administrator can be removed while another one remains', async () => {
    await writeConfig('users.json', {
      ...USERS,
      users: { ...USERS.users, b: { ...USERS.users.b, internalGroups: ['admins'] } }
    });

    const res = await remove('admins', 'b');

    expect(res.status).toBe(204);
    expect((await readUsers()).users.b.internalGroups).toEqual([]);
  });
});

describe('the members of the governance group', () => {
  const ID = 'chat-governance';
  const entries = () => state.audit.filter(entry => entry.resource === 'governance');

  beforeEach(() =>
    writeConfig('groups.json', {
      ...GROUPS,
      groups: { ...GROUPS.groups, [ID]: { id: ID, permissions: { governance: true } } }
    })
  );

  const members = '/api/admin/governance/members';

  test('an admin adds and removes people, themselves included, each on record', async () => {
    const res = await request(appFor())
      .post(members)
      .send({ userIds: ['a', 'b'] });
    expect(res.status).toBe(201);
    expect(res.headers.location).toMatch(/\/api\/admin\/governance\/members$/);
    expect((await readUsers()).users.a.internalGroups).toEqual(['admins', ID]);
    expect(entries()).toHaveLength(1);
    expect(entries()[0].summary).toMatch(/May now read other people's chats.*: a, bob$/);

    const listed = await request(appFor()).get(members);
    expect(listed.body.items.map(member => member.id)).toEqual(['a', 'b']);

    expect((await request(appFor()).delete(`${members}/b`)).status).toBe(204);
    expect(entries()).toHaveLength(2);
    expect(entries()[1].summary).toMatch(/May no longer read other people's chats.*: bob$/);
  });

  test('the group routes show them and change nothing', async () => {
    await request(appFor())
      .post(members)
      .send({ userIds: ['a'] });
    expect((await list(ID)).body.items.map(member => member.id)).toEqual(['a']);
    for (const res of [await add(ID, { userIds: ['b'] }), await remove(ID, 'a')]) {
      expect(res.status).toBe(403);
      expect(res.body.detail).toMatch(/Admin → Governance/);
    }
    expect((await list(ID)).body.items.map(member => member.id)).toEqual(['a']);
  });

  const GWEN = { id: 'g', username: 'gwen', groups: [ID], authMode: 'local', isGovernance: true };
  const candidates = '/api/admin/governance/candidates';
  const record = '/api/admin/governance/record';

  test('a member without admin rights manages them too, and finds who can join', async () => {
    const app = appFor(GWEN);
    const before = await request(app).get(candidates);
    expect(before.body.items.map(user => user.id)).toEqual(['a', 'b', 'c']);
    expect(JSON.stringify(before.body)).not.toMatch(/hash|internalGroups/i);

    const added = await request(app)
      .post(members)
      .send({ userIds: ['b'] });
    expect(added.status).toBe(201);
    expect((await request(app).get(candidates)).body.items.map(user => user.id)).toEqual([
      'a',
      'c'
    ]);
    expect((await request(app).delete(`${members}/b`)).status).toBe(204);
    expect(entries()).toHaveLength(2);
  });

  test('the other group routes stay closed for a member without admin rights', async () => {
    const app = appFor(GWEN);
    expect((await request(app).get('/api/admin/groups/team/members')).status).toBe(403);
    const added = await request(app)
      .post('/api/admin/groups/admins/members')
      .send({ userIds: ['b'] });
    expect(added.status).toBe(403);
  });

  test.each([
    ['a user', { id: 'b', groups: ['users'], authMode: 'local' }],
    ['a content admin', { id: 'b', groups: ['c'], authMode: 'local', isContentAdmin: true }],
    ['someone only listed in the group', { id: 'b', groups: [ID], authMode: 'local' }],
    ['a visitor who is not signed in', null]
  ])('%s reaches none of it', async (_who, user) => {
    const app = appFor(user);
    for (const path of [members, candidates, record]) {
      expect((await request(app).get(path)).status).toBe(403);
    }
    const added = await request(app)
      .post(members)
      .send({ userIds: ['b'] });
    expect(added.status).toBe(403);
    expect((await request(app).delete(`${members}/a`)).status).toBe(403);
    expect(state.queries).toEqual([]);
  });

  test('the record shows changes and reads, and no other part of the audit log', async () => {
    const app = appFor(GWEN);
    const first = await request(app).get(`${record}?kind=reads&limit=1&resource=user&action=*`);
    expect(first.body.items).toEqual([
      {
        ts: '2026-12-27T08:00:00Z',
        actor: { name: 'Gwen' },
        resource: 'chat',
        resourceId: 'chat-1',
        summary: "Read another person's chat"
      }
    ]);
    expect(state.queries[0]).toMatchObject({
      action: 'read',
      resource: ['chat', 'run', 'interaction', 'chatEvidence', 'runEvidence', 'chatLessonCheck'],
      limit: 1,
      offset: 0
    });

    await request(app).get(`${record}?kind=reads&limit=1&cursor=${first.body.nextCursor}`);
    expect(state.queries[1].offset).toBe(1);

    await request(app).get(record);
    expect(state.queries[2]).toMatchObject({ resource: 'governance' });
    expect((await request(app).get(`${record}?kind=toString`)).status).toBe(400);
  });

  test('the other groups write no such entry', async () => {
    await add('team', { userIds: ['c'] });
    expect(entries()).toEqual([]);
  });
});
