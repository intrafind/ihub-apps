#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V294 specs — removing the unused group "Agent Operators".
 *
 * The group goes when nobody uses it and stays, with a warning, when it has
 * mappings, an heir or a member. The group `agents` is never touched, a
 * second run changes nothing, and `server/defaults` no longer ships it.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GROUP_ID,
  up,
  precondition,
  version,
  description
} from '../migrations/V294__remove_agent_operators_group.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let baseDir;

function makeCtx(dir) {
  const writes = [];
  const warnings = [];
  return {
    writes,
    warnings,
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
    warn: text => warnings.push(text)
  };
}

async function seed(groups, users, { platform, usersAt = 'config/users.json' } = {}) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'v294-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (groups !== undefined) {
    await fs.writeFile(path.join(dir, 'config', 'groups.json'), JSON.stringify(groups), 'utf8');
  }
  if (users !== undefined) {
    await fs.mkdir(path.dirname(path.join(dir, usersAt)), { recursive: true });
    await fs.writeFile(path.join(dir, usersAt), JSON.stringify(users), 'utf8');
  }
  if (platform !== undefined) {
    await fs.writeFile(path.join(dir, 'config', 'platform.json'), JSON.stringify(platform), 'utf8');
  }
  return { dir, ctx: makeCtx(dir) };
}

const read = async dir =>
  JSON.parse(await fs.readFile(path.join(dir, 'config/groups.json'), 'utf8'));

const shipped = (extra = {}) => ({
  groups: {
    users: { id: 'users', inherits: ['authenticated'], permissions: { apps: ['*'] } },
    agents: { id: 'agents', inherits: ['authenticated'], permissions: { models: ['*'] } },
    [GROUP_ID]: {
      id: GROUP_ID,
      name: 'Agent Operators',
      inherits: ['authenticated'],
      permissions: { apps: ['*'], models: ['*'] },
      mappings: []
    },
    ...extra
  }
});

describe('migration V294: remove the unused group "Agent Operators"', () => {
  before(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'migration-v294-'));
  });
  after(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  it('has the version and description of its file name', () => {
    assert.equal(version, '294');
    assert.equal(description, 'remove_agent_operators_group');
  });

  it('runs only when groups.json exists', async () => {
    const { ctx } = await seed(undefined);
    assert.equal(await precondition(ctx), false);
    const { ctx: withGroups } = await seed(shipped());
    assert.equal(await precondition(withGroups), true);
  });

  it('removes the group nobody uses and keeps every other group', async () => {
    const { dir, ctx } = await seed(shipped(), {
      users: { u1: { id: 'u1', internalGroups: ['users'] } }
    });
    await up(ctx);
    const { groups } = await read(dir);
    assert.equal(groups[GROUP_ID], undefined);
    assert.deepEqual(Object.keys(groups), ['users', 'agents']);
    assert.deepEqual(ctx.warnings, []);
  });

  it('removes it on an installation without a users file', async () => {
    const { dir, ctx } = await seed(shipped());
    await up(ctx);
    assert.equal((await read(dir)).groups[GROUP_ID], undefined);
  });

  it('keeps the group when it has mappings from an identity provider', async () => {
    const config = shipped();
    config.groups[GROUP_ID].mappings = ['IT-Operators'];
    const { dir, ctx } = await seed(config);
    await up(ctx);
    assert.ok((await read(dir)).groups[GROUP_ID]);
    assert.deepEqual(ctx.writes, []);
    assert.equal(ctx.warnings.length, 1);
  });

  it('keeps the group when another group inherits from it', async () => {
    const { dir, ctx } = await seed(
      shipped({ desk: { id: 'desk', inherits: [GROUP_ID], permissions: {} } })
    );
    await up(ctx);
    assert.ok((await read(dir)).groups[GROUP_ID]);
    assert.match(ctx.warnings[0], /desk/);
  });

  it('keeps the group when a user is a member', async () => {
    for (const user of [{ internalGroups: [GROUP_ID] }, { groups: ['users', GROUP_ID] }]) {
      const { dir, ctx } = await seed(shipped(), { users: { u1: { id: 'u1', ...user } } });
      await up(ctx);
      assert.ok((await read(dir)).groups[GROUP_ID]);
      assert.deepEqual(ctx.writes, []);
      assert.equal(ctx.warnings.length, 1);
    }
  });

  it('reads the members from the configured users file', async () => {
    const platform = { localAuth: { usersFile: 'contents/config/company-users.json' } };
    const member = { users: { u1: { id: 'u1', internalGroups: [GROUP_ID] } } };
    const kept = await seed(shipped(), member, { platform, usersAt: 'config/company-users.json' });
    await up(kept.ctx);
    assert.ok((await read(kept.dir)).groups[GROUP_ID]);

    const nobody = { users: { u1: { id: 'u1', internalGroups: ['users'] } } };
    const gone = await seed(shipped(), nobody, { platform, usersAt: 'config/company-users.json' });
    await up(gone.ctx);
    assert.equal((await read(gone.dir)).groups[GROUP_ID], undefined);
  });

  it('keeps the group when the users file lies outside the contents directory', async () => {
    for (const usersFile of ['/etc/ihub/users.json', 'contents/../users.json', 'data/users.json']) {
      const { dir, ctx } = await seed(shipped(), undefined, {
        platform: { localAuth: { usersFile } }
      });
      await up(ctx);
      assert.ok((await read(dir)).groups[GROUP_ID], usersFile);
      assert.deepEqual(ctx.writes, []);
      assert.match(ctx.warnings[0], /outside the contents directory/);
    }
  });

  it('keeps the group when a sign-in method gives it by default or it gives admin access', async () => {
    const platform = { ldapAuth: { providers: [{ name: 'ad', defaultGroups: [GROUP_ID] }] } };
    const named = await seed(shipped(), undefined, { platform });
    await up(named.ctx);
    assert.ok((await read(named.dir)).groups[GROUP_ID]);
    assert.match(named.ctx.warnings[0], /platform\.json names it/);

    const config = shipped();
    config.groups[GROUP_ID].permissions.adminAccess = true;
    const admin = await seed(config);
    await up(admin.ctx);
    assert.ok((await read(admin.dir)).groups[GROUP_ID]);
    assert.deepEqual(admin.ctx.writes, []);
  });

  it('writes nothing on a second run or when the group is not there', async () => {
    const { ctx } = await seed(shipped());
    await up(ctx);
    assert.deepEqual(ctx.writes, ['config/groups.json']);
    await up(ctx);
    assert.deepEqual(ctx.writes, ['config/groups.json']);
    const { ctx: empty } = await seed({});
    await up(empty);
    assert.deepEqual(empty.writes, []);
  });

  it('a fresh installation ships without the group and with the group "agents"', async () => {
    const defaults = JSON.parse(
      await fs.readFile(path.join(SERVER_DIR, 'defaults/config/groups.json'), 'utf8')
    );
    assert.equal(defaults.groups[GROUP_ID], undefined);
    assert.ok(defaults.groups.agents);
  });
});
