// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The right to read other people's chats stays with single people: no group change hands
 * it to a group.
 *
 * Real ConfigStore on a temporary contents directory. Native-ESM jest.
 */

import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

// A root before the first test: modules read it while they load.
const state = { rootDir: os.tmpdir() };

jest.unstable_mockModule('../pathUtils.js', () => ({
  getRootDir: () => state.rootDir
}));

jest.unstable_mockModule('../storage/bootstrap.js', () => ({
  getStorage: () => null
}));

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => ({}),
    get: () => null,
    getGroups: () => null,
    refreshCacheEntry: async () => {},
    setCacheEntry: () => undefined
  }
}));

jest.unstable_mockModule('../services/AuditLogService.js', () => ({ logAudit: async () => {} }));
jest.unstable_mockModule('../services/ChangeHistoryService.js', () => ({
  saveSnapshot: async () => {}
}));

const { default: registerAdminGroupRoutes } = await import('../routes/admin/groups.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const ADMIN = { id: 'a', username: 'a', groups: ['admins'], authMode: 'local', isAdmin: true };

const GROUPS = {
  groups: {
    admins: { id: 'admins', name: 'Admins', permissions: { adminAccess: true } },
    authenticated: { id: 'authenticated', name: 'Authenticated', permissions: { models: [] } },
    'chat-governance': {
      id: 'chat-governance',
      name: 'Governance',
      permissions: { governance: true }
    },
    team: { id: 'team', name: 'Team', permissions: { models: ['a'] } }
  },
  metadata: {}
};

const file = name => path.join(state.rootDir, 'contents', 'config', name);
const writeConfig = (name, data) => fs.writeFile(file(name), JSON.stringify(data, null, 2));
const readGroups = async () => JSON.parse(await fs.readFile(file('groups.json'), 'utf8')).groups;

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => {
    req.user = ADMIN;
    next();
  });
  registerAdminGroupRoutes(server);
  server.use(errorHandler);
  return server;
}

const put = (id, body) => request(app()).put(`/api/admin/groups/${id}`).send(body);
const create = body => request(app()).post('/api/admin/groups').send(body);

beforeEach(async () => {
  state.rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-governance-group-'));
  await fs.mkdir(path.join(state.rootDir, 'contents', 'config'), { recursive: true });
  await writeConfig('groups.json', GROUPS);
  await writeConfig('platform.json', { localAuth: { enabled: true } });
  await writeConfig('users.json', {
    users: {
      a: {
        id: 'a',
        username: 'a',
        active: true,
        authMethods: ['local'],
        passwordHash: 'h',
        internalGroups: ['admins']
      }
    }
  });
});

afterEach(async () => {
  await fs.rm(state.rootDir, { recursive: true, force: true });
});

const ID = 'chat-governance';

describe('the governance right', () => {
  test.each([
    ['the permission', { permissions: { governance: true } }],
    ['inheriting from the group', { inherits: [ID] }]
  ])('cannot be given to another group through %s', async (_, change) => {
    const before = await readGroups();
    for (const res of [
      await put('admins', { name: 'Admins', permissions: { adminAccess: true }, ...change }),
      await create({ id: 'auditors', name: 'Auditors', ...change })
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('BAD_REQUEST');
    }
    expect(await readGroups()).toEqual(before);
  });

  test.each([
    ['mapped groups', { mappings: ['entra-staff'] }],
    ['parent groups', { inherits: ['admins'] }],
    ['admin rights', { permissions: { adminAccess: true } }],
    ['content admin rights', { permissions: { contentAdmin: true } }]
  ])('its group takes no %s', async (_, change) => {
    const before = await readGroups();
    expect((await put(ID, change)).status).toBe(400);
    expect(await readGroups()).toEqual(before);
  });

  test('its group keeps the right when its texts are changed', async () => {
    const res = await put(ID, { name: 'Compliance', permissions: { models: [] } });
    expect(res.status).toBe(200);
    const group = (await readGroups())[ID];
    expect(group.name).toBe('Compliance');
    expect(group.permissions.governance).toBe(true);
  });

  test('its group cannot be deleted', async () => {
    const res = await request(app()).delete(`/api/admin/groups/${ID}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await readGroups())[ID]).toBeDefined();
  });
});
