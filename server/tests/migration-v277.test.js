#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V277 specs — the `agentFactory` flag leaves features.json (and a
 * stale copy in platform.json); every other flag is left as it is.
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
} from '../migrations/V277__remove_agent_factory_flag.js';

let baseDir = null;

function makeCtx(dir) {
  const writes = [];
  return {
    writes,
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
    warn: () => {}
  };
}

async function setUp({ features, platform }) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (features) {
    await fs.writeFile(path.join(dir, 'config/features.json'), JSON.stringify(features), 'utf8');
  }
  if (platform) {
    await fs.writeFile(path.join(dir, 'config/platform.json'), JSON.stringify(platform), 'utf8');
  }
  return dir;
}

const readJson = async (dir, rel) => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8'));

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v277-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V277 remove the agentFactory feature flag', () => {
  it('exports its version and description', () => {
    assert.equal(version, '277');
    assert.equal(description, 'remove_agent_factory_flag');
  });

  it('runs only when there is a features or platform file', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'empty-'));
    assert.equal(await precondition(makeCtx(dir)), false);
    assert.equal(await precondition(makeCtx(await setUp({ features: {} }))), true);
    assert.equal(await precondition(makeCtx(await setUp({ platform: {} }))), true);
  });

  it('removes the flag from features.json, whatever its value, and keeps the others', async () => {
    for (const value of [true, false]) {
      const dir = await setUp({ features: { agentFactory: value, skills: true } });
      await up(makeCtx(dir));
      assert.deepEqual(await readJson(dir, 'config/features.json'), { skills: true });
    }
  });

  it('removes a stale copy of the flag from platform.json', async () => {
    const dir = await setUp({
      platform: { defaultLanguage: 'en', features: { agentFactory: true, other: 1 } }
    });
    await up(makeCtx(dir));
    assert.deepEqual(await readJson(dir, 'config/platform.json'), {
      defaultLanguage: 'en',
      features: { other: 1 }
    });
  });

  it('writes nothing when no file names the flag, and a second run changes nothing', async () => {
    const dir = await setUp({
      features: { skills: true },
      platform: { defaultLanguage: 'en', features: { other: 1 } }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(ctx.writes, []);

    const named = await setUp({ features: { agentFactory: false } });
    await up(makeCtx(named));
    const again = makeCtx(named);
    await up(again);
    assert.deepEqual(again.writes, []);
  });

  it('the shipped defaults no longer carry the flag', async () => {
    const defaults = JSON.parse(
      await fs.readFile(
        path.join(import.meta.dirname, '..', 'defaults', 'config', 'features.json'),
        'utf8'
      )
    );
    assert.equal(Object.hasOwn(defaults, 'agentFactory'), false);
  });
});
