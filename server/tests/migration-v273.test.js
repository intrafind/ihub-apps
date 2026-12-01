#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V273 specs — `platform.userApps.capabilities.projects` on by default.
 *
 * The `false` V263 seeded becomes `true`; a `true`, a missing key, a missing
 * block and a missing file stay as they are, and a second run changes nothing.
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
} from '../migrations/V273__user_apps_projects_on.js';
import { DEFAULT_USER_APP_SETTINGS } from '../services/userApps/userAppSettings.js';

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

async function seed(platform) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'v273-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (platform !== null) {
    await fs.writeFile(path.join(dir, 'config/platform.json'), JSON.stringify(platform), 'utf8');
  }
  return { dir, ctx: makeCtx(dir) };
}

const readPlatform = async dir =>
  JSON.parse(await fs.readFile(path.join(dir, 'config/platform.json'), 'utf8'));

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v273-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V273 user_apps_projects_on', () => {
  it('has its version and description, and matches the default of the settings reader', () => {
    assert.equal(version, '273');
    assert.equal(description, 'user_apps_projects_on');
    assert.equal(DEFAULT_USER_APP_SETTINGS.capabilities.projects, true);
  });

  it('runs only where platform.json exists', async () => {
    assert.equal(await precondition((await seed(null)).ctx), false);
    assert.equal(await precondition((await seed({})).ctx), true);
  });

  it('turns the seeded false on and keeps everything beside it', async () => {
    const { dir, ctx } = await seed({
      userApps: { capabilities: { webSearch: true, projects: false } }
    });
    await up(ctx);
    assert.deepEqual((await readPlatform(dir)).userApps.capabilities, {
      webSearch: true,
      projects: true
    });
    assert.deepEqual(ctx.writes, ['config/platform.json']);

    const again = makeCtx(dir);
    await up(again);
    assert.deepEqual(again.writes, []);
  });

  it('leaves true, a missing key, a missing block and a missing capabilities object alone', async () => {
    for (const platform of [
      { userApps: { capabilities: { projects: true } } },
      { userApps: { capabilities: { upload: true } } },
      { userApps: {} },
      {}
    ]) {
      const { dir, ctx } = await seed(platform);
      await up(ctx);
      assert.deepEqual(ctx.writes, []);
      assert.deepEqual(await readPlatform(dir), platform);
    }
  });
});
