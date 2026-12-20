#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V289 specs — seeding the `agents` and `publishAgents` group
 * permissions.
 *
 * The built-in groups get the shipped values where the keys are missing,
 * every value an admin set stays, custom groups get nothing, a second run
 * changes nothing, and the seeded values match `server/defaults`.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GROUP_DEFAULTS,
  up,
  precondition,
  version,
  description
} from '../migrations/V289__agent_permissions.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let baseDir;

function makeCtx(dir) {
  const writes = [];
  return {
    writes,
    fileExists: async rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => {
      writes.push(rel);
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    log: () => {},
    warn: () => {}
  };
}

async function seed(groups) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'v289-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (groups !== undefined) {
    await fs.writeFile(path.join(dir, 'config', 'groups.json'), JSON.stringify(groups), 'utf8');
  }
  return { dir, ctx: makeCtx(dir) };
}

const read = async dir =>
  JSON.parse(await fs.readFile(path.join(dir, 'config/groups.json'), 'utf8'));

const builtinGroups = () => ({
  groups: {
    admins: { id: 'admins', permissions: { apps: ['*'], adminAccess: true } },
    users: { id: 'users', permissions: { apps: ['*'] } },
    authenticated: { id: 'authenticated', permissions: { apps: ['*'] } },
    anonymous: { id: 'anonymous', permissions: { apps: ['chat'] } },
    marketing: { id: 'marketing', permissions: { apps: ['chat'] } }
  }
});

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-v289-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V289 agent_permissions', () => {
  it('names itself as the file does', () => {
    assert.equal(version, '289');
    assert.equal(description, 'agent_permissions');
  });

  it('runs only when groups.json exists', async () => {
    assert.equal(await precondition((await seed(builtinGroups())).ctx), true);
    assert.equal(await precondition((await seed()).ctx), false);
  });

  it('gives the built-in groups the shipped values and custom groups nothing', async () => {
    const { dir, ctx } = await seed(builtinGroups());
    await up(ctx);
    const { groups } = await read(dir);
    assert.deepEqual(
      {
        agents: groups.admins.permissions.agents,
        publish: groups.admins.permissions.publishAgents
      },
      { agents: true, publish: true }
    );
    assert.equal(groups.users.permissions.agents, true);
    assert.equal(groups.users.permissions.publishAgents, false);
    assert.equal(groups.authenticated.permissions.agents, true);
    assert.equal(groups.authenticated.permissions.publishAgents, false);
    assert.equal(groups.anonymous.permissions.agents, false);
    assert.equal(groups.anonymous.permissions.publishAgents, false);
    assert.equal(groups.marketing.permissions.agents, undefined);
    assert.equal(groups.marketing.permissions.publishAgents, undefined);
    assert.deepEqual(groups.users.permissions.apps, ['*']);
  });

  it('keeps every value an admin set', async () => {
    const groups = builtinGroups();
    groups.groups.users.permissions.agents = false;
    groups.groups.anonymous.permissions.publishAgents = true;
    const { dir, ctx } = await seed(groups);
    await up(ctx);
    const stored = (await read(dir)).groups;
    assert.equal(stored.users.permissions.agents, false);
    assert.equal(stored.users.permissions.publishAgents, false);
    assert.equal(stored.anonymous.permissions.publishAgents, true);
  });

  it('changes nothing on a second run', async () => {
    const { dir, ctx } = await seed(builtinGroups());
    await up(ctx);
    const first = await read(dir);
    ctx.writes.length = 0;
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
    assert.deepEqual(await read(dir), first);
  });

  it('adds a permissions object to a hand-edited group without one', async () => {
    const { dir, ctx } = await seed({ groups: { users: { id: 'users' } } });
    await up(ctx);
    assert.deepEqual((await read(dir)).groups.users.permissions, {
      agents: true,
      publishAgents: false
    });
  });

  it('skips a groups.json without a groups object', async () => {
    const { ctx } = await seed({ metadata: {} });
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
  });

  it('seeds what server/defaults ships', async () => {
    const shipped = JSON.parse(
      await fs.readFile(path.join(SERVER_DIR, 'defaults/config/groups.json'), 'utf8')
    );
    for (const [groupId, values] of Object.entries(GROUP_DEFAULTS)) {
      for (const [key, value] of Object.entries(values)) {
        assert.equal(shipped.groups[groupId].permissions[key], value, `${groupId}.${key}`);
      }
    }
  });
});
