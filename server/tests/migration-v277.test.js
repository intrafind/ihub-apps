#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V277 specs — removing the old default load-all cap.
 *
 * `projects.loadAllMaxTokens` of exactly 50000 (the value V172 wrote) is
 * removed; any other value is an admin's choice and stays; a platform.json
 * without the key is not written.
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
  description,
  OLD_DEFAULT_LOAD_ALL_MAX_TOKENS
} from '../migrations/V277__remove_default_load_all_cap.js';

let baseDir;

function makeCtx(dir) {
  const logs = [];
  let writes = 0;
  return {
    logs,
    get writes() {
      return writes;
    },
    fileExists: async rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => {
      writes += 1;
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    log: m => logs.push(['info', m]),
    warn: m => logs.push(['warn', m])
  };
}

async function seed(platform) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'v277-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (platform !== null) {
    await fs.writeFile(path.join(dir, 'config/platform.json'), JSON.stringify(platform), 'utf8');
  }
  return dir;
}

async function readPlatform(dir) {
  return JSON.parse(await fs.readFile(path.join(dir, 'config/platform.json'), 'utf8'));
}

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-v277-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V277 identity', () => {
  it('is numbered and described as its file name says', () => {
    assert.equal(version, '277');
    assert.equal(description, 'remove_default_load_all_cap');
    assert.equal(OLD_DEFAULT_LOAD_ALL_MAX_TOKENS, 50000);
  });

  it('runs only when platform.json exists', async () => {
    assert.equal(await precondition(makeCtx(await seed(null))), false);
    assert.equal(await precondition(makeCtx(await seed({}))), true);
  });
});

describe('V277 projects.loadAllMaxTokens', () => {
  it('removes the old default 50000 and keeps every other projects setting', async () => {
    const dir = await seed({
      projects: { retentionDays: 0, loadAllMaxTokens: 50000, refreshTtl: 604800 },
      other: { kept: true }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    const platform = await readPlatform(dir);
    assert.equal('loadAllMaxTokens' in platform.projects, false);
    assert.deepEqual(platform.projects, { retentionDays: 0, refreshTtl: 604800 });
    assert.deepEqual(platform.other, { kept: true });
    assert.equal(ctx.writes, 1);
  });

  it('keeps a value an admin chose, below or above the old default', async () => {
    for (const value of [16000, 120000]) {
      const dir = await seed({ projects: { loadAllMaxTokens: value } });
      const ctx = makeCtx(dir);
      await up(ctx);
      assert.equal((await readPlatform(dir)).projects.loadAllMaxTokens, value);
      assert.equal(ctx.writes, 0);
    }
  });

  it('keeps a value that only looks like the old default (a string)', async () => {
    const dir = await seed({ projects: { loadAllMaxTokens: '50000' } });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.equal((await readPlatform(dir)).projects.loadAllMaxTokens, '50000');
    assert.equal(ctx.writes, 0);
  });

  it('does not write a platform.json without the key or without a projects block', async () => {
    for (const platform of [{}, { projects: { retentionDays: 0 } }]) {
      const dir = await seed(platform);
      const ctx = makeCtx(dir);
      await up(ctx);
      assert.deepEqual(await readPlatform(dir), platform);
      assert.equal(ctx.writes, 0);
    }
  });

  it('is idempotent', async () => {
    const dir = await seed({ projects: { loadAllMaxTokens: 50000 } });
    await up(makeCtx(dir));
    const once = await readPlatform(dir);
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(await readPlatform(dir), once);
    assert.equal(ctx.writes, 0);
  });
});
