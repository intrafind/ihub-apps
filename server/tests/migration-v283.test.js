#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V283 specs — seeding `platform.userWorkflows.triggers` and the
 * `userWorkflowTriggers` group permission.
 *
 * Defaults land where they are missing, every value an admin set stays, only
 * `admins` is granted, custom groups get nothing and a second run changes nothing.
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
} from '../migrations/V283__add_user_workflow_triggers.js';
import { setDefault } from '../migrations/utils.js';
import {
  DEFAULT_USER_WORKFLOW_SETTINGS,
  userWorkflowSettings
} from '../services/userWorkflows/userWorkflowSettings.js';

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
    setDefault,
    log: () => {},
    warn: () => {}
  };
}

async function seed({ platform = null, groups = null } = {}) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'v283-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  const write = (name, data) =>
    fs.writeFile(path.join(dir, 'config', name), JSON.stringify(data), 'utf8');
  if (platform !== null) await write('platform.json', platform);
  if (groups !== null) await write('groups.json', groups);
  return { dir, ctx: makeCtx(dir) };
}

const read = async (dir, rel) => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8'));

const builtinGroups = () => ({
  groups: {
    admins: { id: 'admins', permissions: { apps: ['*'] } },
    users: { id: 'users', permissions: { apps: ['*'] } },
    authenticated: { id: 'authenticated', permissions: { apps: ['*'] } },
    anonymous: { id: 'anonymous', permissions: { apps: ['chat'] } },
    marketing: { id: 'marketing', permissions: { apps: ['chat'] } }
  }
});

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-v283-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V283 add_user_workflow_triggers', () => {
  it('names itself as the file does', () => {
    assert.equal(version, '283');
    assert.equal(description, 'add_user_workflow_triggers');
  });

  it('runs when either file exists', async () => {
    assert.equal(await precondition((await seed({ platform: {} })).ctx), true);
    assert.equal(await precondition((await seed()).ctx), false);
  });

  it('seeds the trigger limits the settings reader would assume anyway', async () => {
    const { dir, ctx } = await seed({ platform: { defaultLanguage: 'en' } });
    await up(ctx);
    const platform = await read(dir, 'config/platform.json');
    assert.deepEqual(platform.userWorkflows.triggers, {
      minIntervalMinutes: 60,
      webhookRunsPerHour: 20
    });
    assert.deepEqual(
      userWorkflowSettings(platform).triggers,
      JSON.parse(JSON.stringify(DEFAULT_USER_WORKFLOW_SETTINGS.triggers))
    );
  });

  it('keeps every value an admin set', async () => {
    const { dir, ctx } = await seed({
      platform: { userWorkflows: { triggers: { minIntervalMinutes: 15 } } },
      groups: { groups: { users: { id: 'users', permissions: { userWorkflowTriggers: true } } } }
    });
    await up(ctx);
    const platform = await read(dir, 'config/platform.json');
    assert.equal(platform.userWorkflows.triggers.minIntervalMinutes, 15);
    assert.equal(platform.userWorkflows.triggers.webhookRunsPerHour, 20);
    const groups = await read(dir, 'config/groups.json');
    assert.equal(groups.groups.users.permissions.userWorkflowTriggers, true);
  });

  it('grants only admins, and no custom group', async () => {
    const { dir, ctx } = await seed({ groups: builtinGroups() });
    await up(ctx);
    const { groups } = await read(dir, 'config/groups.json');
    assert.equal(groups.admins.permissions.userWorkflowTriggers, true);
    for (const id of ['users', 'authenticated', 'anonymous']) {
      assert.equal(groups[id].permissions.userWorkflowTriggers, false, id);
    }
    assert.equal(groups.marketing.permissions.userWorkflowTriggers, undefined);

    const again = makeCtx(dir);
    await up(again);
    assert.deepEqual(again.writes, []);
  });

  it('matches the shipped defaults', async () => {
    const shipped = JSON.parse(
      await fs.readFile(new URL('../defaults/config/platform.json', import.meta.url), 'utf8')
    );
    assert.deepEqual(shipped.userWorkflows.triggers, {
      minIntervalMinutes: 60,
      webhookRunsPerHour: 20
    });
    const groups = JSON.parse(
      await fs.readFile(new URL('../defaults/config/groups.json', import.meta.url), 'utf8')
    );
    assert.equal(groups.groups.admins.permissions.userWorkflowTriggers, true);
    assert.equal(groups.groups.users.permissions.userWorkflowTriggers, false);
  });
});
