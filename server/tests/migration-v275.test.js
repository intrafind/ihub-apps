// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V275 specs — the concurrency of scheduled runs moves from
 * `platform.scheduledTasks` to `platform.runs.unattended`: one to one, never
 * over a value already there, the old keys removed, every other key kept, a
 * second run writes nothing, and a hand-edited file does not break it.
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
  moveTaskConcurrency
} from '../migrations/V275__move_task_concurrency_to_platform_runs.js';

let baseDir = null;

function makeCtx(dir) {
  const writes = [];
  const warnings = [];
  return {
    writes,
    warnings,
    fileExists: rel =>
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
    warn: message => warnings.push(message)
  };
}

async function setUp(platform) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (platform !== undefined) {
    const body = typeof platform === 'string' ? platform : JSON.stringify(platform);
    await fs.writeFile(path.join(dir, 'config/platform.json'), body, 'utf8');
  }
  return dir;
}

const readPlatform = async dir =>
  JSON.parse(await fs.readFile(path.join(dir, 'config/platform.json'), 'utf8'));

async function migrate(platform) {
  const dir = await setUp(platform);
  const ctx = makeCtx(dir);
  await up(ctx);
  return { dir, ctx, platform: await readPlatform(dir) };
}

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v275-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V275 move the scheduled-task concurrency to platform.runs', () => {
  it('exports its version and description', () => {
    assert.equal(version, '275');
    assert.equal(description, 'move_task_concurrency_to_platform_runs');
  });

  it('runs only when there is a platform file', async () => {
    assert.equal(await precondition(makeCtx(await setUp())), false);
    assert.equal(await precondition(makeCtx(await setUp({}))), true);
  });

  it('moves both values one to one and keeps every other key', async () => {
    const { platform, ctx } = await migrate({
      defaultLanguage: 'de',
      scheduledTasks: {
        enabled: true,
        maxTasksPerUser: 7,
        maxConcurrentRuns: 9,
        maxConcurrentRunsPerUser: 3,
        maxRunMinutes: 20,
        staggerMinutes: 2
      }
    });
    assert.deepEqual(platform.runs, { unattended: { maxConcurrent: 9, maxConcurrentPerUser: 3 } });
    assert.deepEqual(platform.scheduledTasks, {
      enabled: true,
      maxTasksPerUser: 7,
      maxRunMinutes: 20,
      staggerMinutes: 2
    });
    assert.equal(platform.defaultLanguage, 'de');
    assert.deepEqual(ctx.writes, ['config/platform.json']);
  });

  it('never overwrites a value an admin already set under runs.unattended', async () => {
    const { platform } = await migrate({
      runs: {
        chatOnRunService: false,
        unattended: { maxConcurrent: 12, maxWallClockMinutes: 15 },
        interactive: { maxWallClockMinutes: 90 }
      },
      scheduledTasks: { maxConcurrentRuns: 2, maxConcurrentRunsPerUser: 5 }
    });
    assert.deepEqual(platform.runs, {
      chatOnRunService: false,
      unattended: { maxConcurrent: 12, maxWallClockMinutes: 15, maxConcurrentPerUser: 5 },
      interactive: { maxWallClockMinutes: 90 }
    });
    assert.deepEqual(platform.scheduledTasks, {});
  });

  it('moves one key when only one is set', async () => {
    const { platform } = await migrate({ scheduledTasks: { maxConcurrentRunsPerUser: 2 } });
    assert.deepEqual(platform.runs, { unattended: { maxConcurrentPerUser: 2 } });
    assert.deepEqual(platform.scheduledTasks, {});
  });

  it('copies a hand-edited value as it is: the server clamps it when it reads it', async () => {
    const { platform } = await migrate({
      scheduledTasks: { maxConcurrentRuns: '6', maxConcurrentRunsPerUser: 0 }
    });
    assert.deepEqual(platform.runs.unattended, { maxConcurrent: '6', maxConcurrentPerUser: 0 });
  });

  it('drops an empty value without copying it', async () => {
    const { platform } = await migrate({
      scheduledTasks: { maxConcurrentRuns: null, maxConcurrentRunsPerUser: 2 }
    });
    assert.deepEqual(platform.runs.unattended, { maxConcurrentPerUser: 2 });
    assert.equal(Object.hasOwn(platform.scheduledTasks, 'maxConcurrentRuns'), false);
  });

  it('is idempotent: a second run writes nothing and changes nothing', async () => {
    const { dir, platform: first } = await migrate({
      scheduledTasks: { maxConcurrentRuns: 9, maxConcurrentRunsPerUser: 3 }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
    assert.deepEqual(await readPlatform(dir), first);
  });

  it('writes nothing when the old keys are absent or there is no scheduledTasks block', async () => {
    for (const platform of [{}, { scheduledTasks: { enabled: false } }, { scheduledTasks: 'x' }]) {
      const { ctx } = await migrate(platform);
      assert.deepEqual(ctx.writes, [], JSON.stringify(platform));
    }
  });

  it('leaves the keys in place, with a warning, when runs or runs.unattended is not an object', async () => {
    for (const runs of ['on', [], { unattended: 4 }]) {
      const { platform, ctx } = await migrate({
        runs,
        scheduledTasks: { maxConcurrentRuns: 9, maxConcurrentRunsPerUser: 3 }
      });
      assert.deepEqual(ctx.writes, [], JSON.stringify(runs));
      assert.equal(ctx.warnings.length, 1);
      assert.equal(platform.scheduledTasks.maxConcurrentRuns, 9);
      assert.deepEqual(platform.runs, runs);
    }
  });

  it('reports what it did', () => {
    const platform = { scheduledTasks: { maxConcurrentRuns: 9 }, runs: { unattended: {} } };
    const { changed, notes } = moveTaskConcurrency(platform);
    assert.equal(changed, true);
    assert.deepEqual(notes, [
      'scheduledTasks.maxConcurrentRuns moved to runs.unattended.maxConcurrent'
    ]);
  });
});
