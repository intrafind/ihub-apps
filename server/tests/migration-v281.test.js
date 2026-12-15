// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V281 specs — models with an uppercase ID get their lowercase ID,
 * and every stored reference follows.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { up, version } from '../migrations/V281__lowercase_model_ids.js';
import {
  list,
  makeCtx,
  read,
  runTwice as runTwiceWith,
  snapshot,
  write
} from './helpers/migrationFsContext.js';

let baseDir;

/** An install with an uppercase model and references to it everywhere. */
async function seed(dir) {
  await write(dir, 'models/GPT-Custom.json', {
    id: 'GPT-Custom',
    modelId: 'GPT-Custom',
    name: { en: 'GPT-Custom' },
    modelType: 'chat'
  });
  await write(dir, 'models/small.json', { id: 'small', modelId: 'small' });
  await write(dir, 'apps/chat.json', {
    id: 'chat',
    name: { en: 'GPT-Custom' },
    preferredModel: 'GPT-Custom',
    allowedModels: ['GPT-Custom', 'small'],
    settings: { model: { enabled: true, filter: { id: 'gpt-custom' } } }
  });
  await write(dir, 'workflows/review.json', {
    id: 'review',
    config: { defaultModelId: 'GPT-Custom' },
    nodes: [{ id: 'n1', config: { modelId: 'GPT-CUSTOM', prompt: 'GPT-Custom' } }]
  });
  await write(dir, 'agents/profiles/helper.json', {
    id: 'helper',
    preferredModel: 'GPT-Custom',
    nodeModels: { agent: 'GPT-Custom', verify: 'small' }
  });
  await write(dir, 'config/groups.json', {
    groups: { users: { id: 'users', permissions: { models: ['GPT-Custom', '*'] } } }
  });
  await write(dir, 'config/platform.json', {
    chat: { titles: { enabled: true, modelId: 'GPT-Custom' } },
    speech: { modelName: 'GPT-Custom' }
  });
  await write(dir, 'config/providers.json', { providers: [{ id: 'p', models: ['GPT-Custom'] }] });
  await write(dir, 'config/installations.json', {
    installations: {
      'model:GPT-Custom': { type: 'model', itemId: 'GPT-Custom' },
      'app:chat': { type: 'app', itemId: 'chat' }
    }
  });
  await write(dir, 'data/change-history/model/GPT-Custom/1.json', { before: {}, after: {} });
}

const runTwice = dir => runTwiceWith(up, dir);

describe('migration V281 — models get lowercase IDs', () => {
  before(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v281-'));
  });
  after(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  it('has version 281', () => assert.equal(version, '281'));

  it('does nothing to an install without uppercase model IDs', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'models/small.json', { id: 'small' });
    await write(dir, 'apps/chat.json', { id: 'chat', preferredModel: 'SMALL' });
    const before = await snapshot(dir);
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(await snapshot(dir), before);
    assert.deepEqual(ctx.warnings, []);
  });

  it('runs on an install with no models or config at all', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await up(makeCtx(dir));
    assert.deepEqual(await snapshot(dir), {});
  });

  describe('an uppercase model with references everywhere', () => {
    let dir;
    let ctx;
    before(async () => {
      dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
      await seed(dir);
      ctx = await runTwice(dir);
    });

    it('lowercases the ID, renames the file and keeps the provider model name', async () => {
      assert.deepEqual(await list(dir, 'models'), ['gpt-custom.json', 'small.json']);
      const model = await read(dir, 'models/gpt-custom.json');
      assert.equal(model.id, 'gpt-custom');
      assert.equal(model.modelId, 'GPT-Custom');
      assert.deepEqual(model.name, { en: 'GPT-Custom' });
      assert.deepEqual(ctx.warnings, []);
    });

    it('rewrites the model references of apps, workflows and agents, in any case', async () => {
      const app = await read(dir, 'apps/chat.json');
      assert.equal(app.preferredModel, 'gpt-custom');
      assert.deepEqual(app.allowedModels, ['gpt-custom', 'small']);
      assert.deepEqual(app.name, { en: 'GPT-Custom' }, 'a name is not a reference');
      const workflow = await read(dir, 'workflows/review.json');
      assert.equal(workflow.config.defaultModelId, 'gpt-custom');
      assert.equal(workflow.nodes[0].config.modelId, 'gpt-custom');
      assert.equal(workflow.nodes[0].config.prompt, 'GPT-Custom', 'a prompt is not a reference');
      const profile = await read(dir, 'agents/profiles/helper.json');
      assert.equal(profile.preferredModel, 'gpt-custom');
      assert.deepEqual(profile.nodeModels, { agent: 'gpt-custom', verify: 'small' });
    });

    it('rewrites group permissions and platform settings, not names or providers', async () => {
      const { groups } = await read(dir, 'config/groups.json');
      assert.deepEqual(groups.users.permissions.models, ['gpt-custom', '*']);
      const platform = await read(dir, 'config/platform.json');
      assert.equal(platform.chat.titles.modelId, 'gpt-custom');
      assert.equal(platform.speech.modelName, 'GPT-Custom');
      const providers = await read(dir, 'config/providers.json');
      assert.deepEqual(providers.providers[0].models, ['GPT-Custom']);
    });

    it('rewrites the installation record and moves the change history', async () => {
      const { installations } = await read(dir, 'config/installations.json');
      assert.deepEqual(installations, {
        'model:gpt-custom': { type: 'model', itemId: 'gpt-custom' },
        'app:chat': { type: 'app', itemId: 'chat' }
      });
      assert.deepEqual(await list(dir, 'data/change-history/model'), ['gpt-custom']);
    });
  });

  it('leaves two models whose IDs only differ in case alone, with a warning', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'models/GPT.json', { id: 'GPT' });
    await write(dir, 'models/gpt.json', { id: 'gpt' });
    await write(dir, 'apps/chat.json', { id: 'chat', preferredModel: 'GPT' });
    const before = await snapshot(dir);
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(await snapshot(dir), before);
    assert.equal(ctx.warnings.length, 1);
    assert.match(ctx.warnings[0], /models\/GPT\.json, models\/gpt\.json/);
  });

  it('keeps the file name when it differs from the ID', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'models/custom.json', { id: 'Custom' });
    await runTwice(dir);
    assert.deepEqual(await list(dir, 'models'), ['custom.json']);
    assert.equal((await read(dir, 'models/custom.json')).id, 'custom');
  });

  it('leaves an ID alone that is not valid in lowercase either', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'models/bad.json', { id: 'Bad Model' });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.equal((await read(dir, 'models/bad.json')).id, 'Bad Model');
    assert.equal(ctx.warnings.length, 1);
  });
});
