// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V291: the governance group, with everyone in it who is an admin today.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_ID, up, precondition } from '../migrations/V291__governance_group.js';
import { getRootDir } from '../pathUtils.js';
import { GOVERNANCE_GROUP_ID } from '../../shared/governance.js';

const DEFAULTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../defaults');

let baseDir;
before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-v291-'));
});
after(() => fs.rm(baseDir, { recursive: true, force: true }));

const GROUPS = {
  admins: { id: 'admins', permissions: { adminAccess: true } },
  operators: { id: 'operators', inherits: ['admins'], permissions: {} },
  users: { id: 'users', permissions: { adminAccess: false } }
};

const local = (...internalGroups) => ({ authMethods: ['local'], internalGroups });

/** Run the migration over a scratch directory and return what it wrote. */
async function migrate({ groups = GROUPS, users, platform, usersFile = 'config/users.json' }) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'run-'));
  const file = rel => path.join(dir, rel);
  const readJson = async rel => JSON.parse(await fs.readFile(file(rel), 'utf8'));
  const writeJson = async (rel, data) => {
    await fs.mkdir(path.dirname(file(rel)), { recursive: true });
    await fs.writeFile(file(rel), JSON.stringify(data));
  };
  const messages = [];
  const ctx = {
    contentsDir: dir,
    readJson,
    writeJson,
    fileExists: rel =>
      fs.access(file(rel)).then(
        () => true,
        () => false
      ),
    readDefaultJson: async rel => JSON.parse(await fs.readFile(path.join(DEFAULTS, rel), 'utf8')),
    log: () => {},
    warn: message => messages.push(message)
  };
  await writeJson('config/groups.json', { groups });
  if (platform) await writeJson('config/platform.json', platform(dir));
  if (users) await writeJson(usersFile, { users });
  assert.equal(await precondition(ctx), true);
  const run = async () => {
    await up(ctx);
    return {
      groups: (await readJson('config/groups.json')).groups,
      users: users ? (await readJson(usersFile)).users : undefined,
      messages
    };
  };
  return { ...(await run()), run, ctx };
}

describe('migration V291', () => {
  it('adds the group as a fresh installation has it, and leaves the others alone', async () => {
    const { groups } = await migrate({});
    const defaults = JSON.parse(
      await fs.readFile(path.join(DEFAULTS, 'config/groups.json'), 'utf8')
    );
    assert.equal(GROUP_ID, GOVERNANCE_GROUP_ID);
    assert.deepEqual(groups[GROUP_ID], defaults.groups[GROUP_ID]);
    assert.equal(groups[GROUP_ID].permissions.governance, true);
    assert.deepEqual({ ...groups, [GROUP_ID]: undefined }, { ...GROUPS, [GROUP_ID]: undefined });
  });

  it('adds every admin: by hand, through inheritance and from the last sign-in', async () => {
    const { users } = await migrate({
      users: {
        direct: local('admins'),
        inherited: local('users', 'operators'),
        sso: { authMethods: ['oidc'], internalGroups: [], groupSnapshot: { groups: ['admins'] } },
        person: local('users'),
        none: { authMethods: ['local'] }
      }
    });
    assert.deepEqual(users.direct.internalGroups, ['admins', GROUP_ID]);
    assert.deepEqual(users.inherited.internalGroups, ['users', 'operators', GROUP_ID]);
    assert.deepEqual(users.sso.internalGroups, [GROUP_ID]);
    assert.deepEqual(users.person, local('users'));
    assert.deepEqual(users.none, { authMethods: ['local'] });
  });

  it('leaves the external users nobody can judge yet to their next sign-in', async () => {
    const { users } = await migrate({
      users: {
        unknown: { authMethods: ['oidc'], internalGroups: [] },
        known: { authMethods: ['oidc'], internalGroups: [], groupSnapshot: { groups: ['users'] } }
      }
    });
    assert.equal(users.unknown.governancePending, true);
    assert.deepEqual(users.unknown.internalGroups, []);
    assert.equal(users.known.governancePending, undefined);
  });

  it('takes the id from whoever had it before the group existed', async () => {
    const { users } = await migrate({ users: { stray: local('users', GROUP_ID) } });
    assert.deepEqual(users.stray.internalGroups, ['users']);
  });

  it('adds nobody a second time: a member an admin removed stays out', async () => {
    const { run, ctx } = await migrate({ users: { direct: local('admins') } });
    await ctx.writeJson('config/users.json', { users: { direct: local('admins') } });
    assert.deepEqual((await run()).users.direct.internalGroups, ['admins']);
  });

  it('finds a moved user file, and says so when it cannot reach it', async () => {
    const target = dir => path.join(dir, 'people/users.json');
    // Relative to the installation root, or absolute.
    for (const usersFileOf of [dir => path.relative(getRootDir(), target(dir)), target]) {
      const moved = await migrate({
        platform: dir => ({ localAuth: { usersFile: usersFileOf(dir) } }),
        usersFile: 'people/users.json',
        users: { direct: local('admins') }
      });
      assert.deepEqual(moved.users.direct.internalGroups, ['admins', GROUP_ID]);
    }

    // `people/users.json` is next to the contents directory, not in it.
    for (const usersFile of ['/etc/users.json', 'people/users.json']) {
      const outside = await migrate({ platform: () => ({ localAuth: { usersFile } }) });
      assert.equal(outside.messages.length, 1, usersFile);
      assert.equal(outside.groups[GROUP_ID].permissions.governance, true);
    }
  });
});
