// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `runLimits` on a group (#3781): the run limits of `platform.runs` a group
 * lowers for its members, set in the group's JSON view. PUT and POST of
 * /api/admin/groups store it, `null` removes it, a save without it keeps it,
 * and a key the group may not set (a limit of the whole installation) or a
 * value out of range is refused with 400.
 *
 * Real ConfigStore on a temporary contents directory. Native-ESM jest.
 */

import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const state = { rootDir: os.tmpdir() };

jest.unstable_mockModule('../pathUtils.js', () => ({
  getRootDir: () => state.rootDir
}));

jest.unstable_mockModule('../storage/bootstrap.js', () => ({
  getStorage: () => null,
  readFacet: () => null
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
    interns: {
      id: 'interns',
      name: 'Interns',
      permissions: { models: [] },
      runLimits: { unattended: { maxConcurrentPerUser: 1 } }
    }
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
const post = body => request(app()).post('/api/admin/groups').send(body);

beforeEach(async () => {
  state.rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-group-run-limits-'));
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

describe('runLimits on a group', () => {
  test('PUT stores them and drops empty sections', async () => {
    const res = await put('interns', {
      runLimits: { interactive: { maxWallClockMinutes: 20 }, subAgents: {} }
    });
    expect(res.status).toBe(200);
    expect((await readGroups()).interns.runLimits).toEqual({
      interactive: { maxWallClockMinutes: 20 }
    });
  });

  test('a PUT without runLimits keeps them', async () => {
    const res = await put('interns', { name: 'Trainees' });
    expect(res.status).toBe(200);
    const interns = (await readGroups()).interns;
    expect(interns.name).toBe('Trainees');
    expect(interns.runLimits).toEqual({ unattended: { maxConcurrentPerUser: 1 } });
  });

  test('null removes them', async () => {
    const res = await put('interns', { runLimits: null });
    expect(res.status).toBe(200);
    expect(Object.hasOwn((await readGroups()).interns, 'runLimits')).toBe(false);
  });

  test('a limit of the whole installation or a value out of range is refused', async () => {
    for (const runLimits of [
      { unattended: { maxConcurrent: 2 } },
      { interactive: { maxWallClockMinutes: 0 } },
      { interactive: { maxWallClockMinutes: 'long' } }
    ]) {
      const res = await put('interns', { runLimits });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('BAD_REQUEST');
      expect(res.body.detail).toMatch(/runLimits/);
    }
    expect((await readGroups()).interns.runLimits).toEqual({
      unattended: { maxConcurrentPerUser: 1 }
    });
  });

  test('POST stores them on a new group', async () => {
    const res = await post({
      id: 'research',
      name: 'Research',
      permissions: { models: [] },
      runLimits: { interactive: { maxWallClockMinutes: -1 } }
    });
    expect(res.status).toBe(200);
    expect((await readGroups()).research.runLimits).toEqual({
      interactive: { maxWallClockMinutes: -1 }
    });
  });
});
