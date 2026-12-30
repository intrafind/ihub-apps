#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V291 specs — giving back the skills grant that admin saves
 * dropped before #2353.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  up,
  precondition,
  version,
  description
} from '../migrations/V291__restore_lost_skills_grants.js';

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
    readDefaultJson: async rel =>
      JSON.parse(await fs.readFile(path.join(SERVER_DIR, 'defaults', rel), 'utf8')),
    writeJson: async (rel, data) => {
      writes.push(rel);
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    log: () => {},
    warn: () => {}
  };
}

async function seed(groups) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'v291-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (groups !== undefined) {
    await fs.writeFile(path.join(dir, 'config', 'groups.json'), JSON.stringify(groups), 'utf8');
  }
  return { dir, ctx: makeCtx(dir) };
}

const read = async dir =>
  JSON.parse(await fs.readFile(path.join(dir, 'config/groups.json'), 'utf8'));

// The groups as an installation has them after an admin saved them before #2353.
const lostGrants = () => ({
  groups: {
    admins: { id: 'admins', permissions: { apps: ['*'], adminAccess: true } },
    users: { id: 'users', permissions: { apps: ['chat'] } },
    authenticated: { id: 'authenticated', permissions: { apps: [] } },
    anonymous: { id: 'anonymous', permissions: { apps: ['chat'] } },
    agents: { id: 'agents', permissions: { apps: [] } },
    marketing: { id: 'marketing', permissions: { apps: ['social-media'] } }
  }
});

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-v291-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V291 restore_lost_skills_grants', () => {
  it('names itself as the file does', () => {
    assert.equal(version, '291');
    assert.equal(description, 'restore_lost_skills_grants');
  });

  it('runs only when groups.json exists', async () => {
    assert.equal(await precondition((await seed(lostGrants())).ctx), true);
    assert.equal(await precondition((await seed()).ctx), false);
  });

  it('gives built-in groups the shipped grant and leaves custom groups alone', async () => {
    const { dir, ctx } = await seed(lostGrants());
    await up(ctx);
    const { groups } = await read(dir);
    assert.deepEqual(groups.admins.permissions.skills, ['*']);
    assert.deepEqual(groups.users.permissions.skills, ['*']);
    assert.deepEqual(groups.authenticated.permissions.skills, ['*']);
    assert.deepEqual(groups.anonymous.permissions.skills, []);
    assert.deepEqual(groups.agents.permissions.skills, []);
    assert.equal(groups.marketing.permissions.skills, undefined);
    assert.deepEqual(groups.users.permissions.apps, ['chat']);
  });

  it('keeps a grant an admin set, also an empty one', async () => {
    const groups = lostGrants();
    groups.groups.users.permissions.skills = [];
    groups.groups.admins.permissions.skills = ['pdf'];
    const { dir, ctx } = await seed(groups);
    await up(ctx);
    const after = (await read(dir)).groups;
    assert.deepEqual(after.users.permissions.skills, []);
    assert.deepEqual(after.admins.permissions.skills, ['pdf']);
  });

  it('changes nothing on a second run', async () => {
    const { dir, ctx } = await seed(lostGrants());
    await up(ctx);
    const first = await read(dir);
    ctx.writes.length = 0;
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
    assert.deepEqual(await read(dir), first);
  });

  it('skips a groups.json without a groups object', async () => {
    const { ctx } = await seed({ metadata: {} });
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
  });
});
