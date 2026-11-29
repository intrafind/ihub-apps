#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V269 specs — "apps as tools" is removed from chat.
 *
 * The `appAsTool` flag leaves features.json (and a stale copy in
 * platform.json), the `apps` list leaves every app, an `appAsTool` entry
 * leaves `requiredFeatures`, and everything else is left as it is.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  up,
  precondition,
  migrateApp,
  version,
  description
} from '../migrations/V269__remove_app_as_tool.js';

let baseDir = null;

function makeCtx(dir) {
  const logs = [];
  const writes = [];
  return {
    logs,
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
    listFiles: async (directory, pattern) => {
      const suffix = pattern.replaceAll('*', '');
      try {
        return (await fs.readdir(path.join(dir, directory))).filter(name => name.endsWith(suffix));
      } catch {
        return [];
      }
    },
    log: m => logs.push(['info', m]),
    warn: m => logs.push(['warn', m])
  };
}

async function setUp({ features, platform, apps = {} }) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  await fs.mkdir(path.join(dir, 'apps'), { recursive: true });
  if (features) {
    await fs.writeFile(path.join(dir, 'config/features.json'), JSON.stringify(features), 'utf8');
  }
  if (platform) {
    await fs.writeFile(path.join(dir, 'config/platform.json'), JSON.stringify(platform), 'utf8');
  }
  for (const [id, app] of Object.entries(apps)) {
    await fs.writeFile(path.join(dir, `apps/${id}.json`), JSON.stringify(app), 'utf8');
  }
  return dir;
}

const readJson = async (dir, rel) => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8'));

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v269-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V269 remove apps as tools from chat', () => {
  it('exports its version and description', () => {
    assert.equal(version, '269');
    assert.equal(description, 'remove_app_as_tool');
  });

  it('runs only when there is something to read', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'empty-'));
    assert.equal(await precondition(makeCtx(dir)), false);
    assert.equal(await precondition(makeCtx(await setUp({ features: {} }))), true);
    assert.equal(await precondition(makeCtx(await setUp({ apps: { chat: {} } }))), true);
  });

  it('removes the flag from features.json, whatever its value, and keeps the others', async () => {
    for (const value of [true, false]) {
      const dir = await setUp({
        features: { agentFactory: false, appAsTool: value, skills: true }
      });
      await up(makeCtx(dir));
      assert.deepEqual(await readJson(dir, 'config/features.json'), {
        agentFactory: false,
        skills: true
      });
    }
  });

  it('removes a stale copy of the flag from platform.json', async () => {
    const dir = await setUp({
      platform: { defaultLanguage: 'en', features: { appAsTool: true, other: 1 } }
    });
    await up(makeCtx(dir));
    assert.deepEqual(await readJson(dir, 'config/platform.json'), {
      defaultLanguage: 'en',
      features: { other: 1 }
    });
  });

  it('removes `apps` from an app and leaves the rest of it', async () => {
    const dir = await setUp({
      apps: {
        concierge: { id: 'concierge', apps: ['a', 'b'], workflows: ['w'] },
        plain: { id: 'plain', workflows: ['w'] }
      }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(await readJson(dir, 'apps/concierge.json'), {
      id: 'concierge',
      workflows: ['w']
    });
    // Nothing is carried over (no `subAgents`): the deepEqual above holds the whole app.
    assert.deepEqual(ctx.writes, ['apps/concierge.json']);
  });

  it('removes `appAsTool` from requiredFeatures, and the list when it is then empty', () => {
    assert.deepEqual(
      migrateApp({ id: 'a', requiredFeatures: ['appAsTool', 'skills'] }).app.requiredFeatures,
      ['skills']
    );
    assert.equal(
      Object.hasOwn(
        migrateApp({ id: 'a', requiredFeatures: ['appAsTool'] }).app,
        'requiredFeatures'
      ),
      false
    );
  });

  it('disables an app that required the feature when the feature was off', async () => {
    for (const features of [{ appAsTool: false }, {}, undefined]) {
      const dir = await setUp({
        features,
        apps: { concierge: { id: 'concierge', requiredFeatures: ['appAsTool'] } }
      });
      const ctx = makeCtx(dir);
      await up(ctx);
      assert.deepEqual(await readJson(dir, 'apps/concierge.json'), {
        id: 'concierge',
        enabled: false
      });
      assert.ok(ctx.logs.some(([, m]) => /concierge\.json: .*disabled/.test(m)));
    }
  });

  it('leaves an app that required the feature enabled when the feature was on', async () => {
    const dir = await setUp({
      features: { appAsTool: true },
      apps: {
        concierge: { id: 'concierge', enabled: true, requiredFeatures: ['appAsTool', 'skills'] }
      }
    });
    await up(makeCtx(dir));
    assert.deepEqual(await readJson(dir, 'apps/concierge.json'), {
      id: 'concierge',
      enabled: true,
      requiredFeatures: ['skills']
    });
  });

  it('does not disable an app that only listed `apps`', () => {
    const { app } = migrateApp({ id: 'a', apps: ['b'] });
    assert.deepEqual(app, { id: 'a' });
  });

  it('writes nothing when nothing names the feature or the list', async () => {
    const dir = await setUp({
      features: { skills: true },
      platform: { features: { other: 1 } },
      apps: { plain: { id: 'plain', requiredFeatures: ['skills'] } }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
  });

  it('is idempotent', async () => {
    const dir = await setUp({
      features: { appAsTool: true },
      apps: { concierge: { id: 'concierge', apps: ['a'] } }
    });
    await up(makeCtx(dir));
    const again = makeCtx(dir);
    await up(again);
    assert.deepEqual(again.writes, []);
  });

  it('leaves an app file it cannot read as it is, with a warning', async () => {
    const dir = await setUp({});
    await fs.writeFile(path.join(dir, 'apps/broken.json'), '{ not json', 'utf8');
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.equal(await fs.readFile(path.join(dir, 'apps/broken.json'), 'utf8'), '{ not json');
    assert.ok(ctx.logs.some(([level, m]) => level === 'warn' && /broken\.json/.test(m)));
  });
});
