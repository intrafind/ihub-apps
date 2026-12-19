// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V288 specs — the built-in `users` group runs every workflow.
 *
 * `users` gets `workflows: ["*"]` where it lists none; a list an admin set
 * stays (also an empty one), no other group is touched, and a second run
 * changes nothing.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  up,
  precondition,
  version,
  description
} from '../migrations/V288__users_group_runs_workflows.js';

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
  const dir = await fs.mkdtemp(path.join(baseDir, 'v288-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (groups !== null) {
    await fs.writeFile(path.join(dir, 'config', 'groups.json'), JSON.stringify(groups), 'utf8');
  }
  return { dir, ctx: makeCtx(dir) };
}

const read = async dir =>
  JSON.parse(await fs.readFile(path.join(dir, 'config/groups.json'), 'utf8'));

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-v288-'));
});
after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V288 users_group_runs_workflows', () => {
  it('is version 288', () => {
    assert.equal(version, '288');
    assert.equal(description, 'users_group_runs_workflows');
  });

  it('runs only where groups.json exists', async () => {
    const { ctx } = await seed(null);
    assert.equal(await precondition(ctx), false);
  });

  it('grants every workflow to users and leaves the other groups alone', async () => {
    const { dir, ctx } = await seed({
      groups: {
        users: { id: 'users', permissions: { apps: ['*'] } },
        authenticated: { id: 'authenticated', permissions: { apps: ['*'] } },
        anonymous: { id: 'anonymous', permissions: {} }
      }
    });
    assert.equal(await precondition(ctx), true);
    await up(ctx);
    const after = await read(dir);
    assert.deepEqual(after.groups.users.permissions.workflows, ['*']);
    assert.equal(after.groups.authenticated.permissions.workflows, undefined);
    assert.equal(after.groups.anonymous.permissions.workflows, undefined);

    await up(ctx);
    assert.deepEqual(ctx.writes, ['config/groups.json'], 'a second run writes nothing');
  });

  it('keeps a list an admin set, also an empty one', async () => {
    for (const workflows of [[], ['summarize']]) {
      const { dir, ctx } = await seed({
        groups: { users: { id: 'users', permissions: { workflows } } }
      });
      await up(ctx);
      assert.deepEqual((await read(dir)).groups.users.permissions.workflows, workflows);
      assert.deepEqual(ctx.writes, []);
    }
  });

  it('does nothing without a users group', async () => {
    const { ctx } = await seed({ groups: { admins: { id: 'admins', permissions: {} } } });
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
  });
});
