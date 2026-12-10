// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V275 specs — apps and workflows with an uppercase ID get their
 * lowercase ID, and every stored reference follows (#4163).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { up, version } from '../migrations/V275__lowercase_app_and_workflow_ids.js';

let baseDir;

function makeCtx(dir) {
  const warnings = [];
  const ctx = {
    warnings,
    fileExists: async rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => {
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    moveFile: async (from, to) => fs.rename(path.join(dir, from), path.join(dir, to)),
    listFiles: async (rel, pattern) => {
      let entries;
      try {
        entries = await fs.readdir(path.join(dir, rel));
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
        throw error;
      }
      if (!pattern) return entries;
      const regex = new RegExp(`^${pattern.replaceAll('.', '\\.').replaceAll('*', '.*')}$`);
      return entries.filter(entry => regex.test(entry));
    },
    log: () => {},
    warn: message => warnings.push(message)
  };
  return ctx;
}

async function write(dir, rel, data) {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
}

const read = async (dir, rel) => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8'));
const list = async (dir, rel) => (await fs.readdir(path.join(dir, rel))).sort();

/** A snapshot of every file below `dir`, to prove a second run changes nothing. */
async function snapshot(dir) {
  const out = {};
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    out[path.relative(dir, full)] = await fs.readFile(full, 'utf8');
  }
  return out;
}

/** An install with an uppercase app, an uppercase workflow and references to both everywhere. */
async function seed(dir) {
  await write(dir, 'apps/MyApp.json', { id: 'MyApp', name: { en: 'Mine' }, workflows: ['Review'] });
  await write(dir, 'apps/child.json', { id: 'child', parentId: 'MyApp' });
  await write(dir, 'apps/chat.json', { id: 'chat' });
  await write(dir, 'workflows/Review.json', {
    id: 'Review',
    nodes: [
      { id: 'n1', config: { apps: ['MyApp', 'chat'] } },
      { id: 'loop', nodes: [{ config: { apps: ['MYAPP'] } }] }
    ]
  });
  await write(dir, 'prompts/summary.json', { id: 'summary', appId: 'MyApp' });
  await write(dir, 'projects/faq.json', { id: 'faq', defaultAppId: 'MyApp' });
  await write(dir, 'agents/profiles/helper.json', {
    id: 'helper',
    apps: ['MyApp'],
    workflow: {
      ref: 'external',
      workflowId: 'Review',
      definition: { nodes: [{ config: { apps: ['MyApp'] } }] }
    }
  });
  await write(dir, 'config/groups.json', {
    groups: {
      users: { id: 'users', permissions: { apps: ['MyApp', '*'], workflows: ['Review'] } }
    }
  });
  await write(dir, 'config/ui.json', {
    startPage: { defaultAppId: 'MyApp', featuredAppIds: ['MyApp', 'chat'] }
  });
  await write(dir, 'config/platform.json', {
    officeIntegration: { startPage: { defaultAppId: 'MyApp', featuredAppIds: ['MyApp'] } },
    projects: { defaultAppId: 'MyApp' },
    mcpServer: { a2a: { defaultSkill: 'workflow__Review' } },
    oauth: { cimd: { allowedApps: ['MyApp'] } }
  });
  await write(dir, 'config/oauth-clients.json', {
    clients: { client_1: { allowedApps: ['MyApp', 'chat'] } }
  });
  await write(dir, 'config/installations.json', {
    installations: {
      'app:MyApp': { type: 'app', itemId: 'MyApp' },
      'workflow:Review': { type: 'workflow', itemId: 'Review' },
      'model:GPT': { type: 'model', itemId: 'GPT' }
    }
  });
  await write(dir, 'data/change-history/app/MyApp/1.json', { before: {}, after: {} });
  await write(dir, 'workflows/.history/Review/1.json', { before: {}, after: {} });
}

async function runTwice(dir) {
  const ctx = makeCtx(dir);
  await up(ctx);
  const first = await snapshot(dir);
  await up(makeCtx(dir));
  assert.deepEqual(await snapshot(dir), first, 'a second run changes nothing');
  return ctx;
}

describe('migration V275 — apps and workflows get lowercase IDs', () => {
  before(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v275-'));
  });
  after(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  it('has version 275', () => assert.equal(version, '275'));

  it('does nothing to an install without uppercase IDs', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'apps/chat.json', { id: 'chat' });
    await write(dir, 'config/ui.json', { startPage: { featuredAppIds: ['chat'] } });
    const before = await snapshot(dir);
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(await snapshot(dir), before);
    assert.deepEqual(ctx.warnings, []);
  });

  it('runs on an install with no apps, workflows or config at all', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await up(makeCtx(dir));
    assert.deepEqual(await snapshot(dir), {});
  });

  describe('an uppercase app and workflow with references everywhere', () => {
    let dir;
    let ctx;
    before(async () => {
      dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
      await seed(dir);
      ctx = await runTwice(dir);
    });

    it('lowercases the IDs and renames the files', async () => {
      assert.deepEqual(await list(dir, 'apps'), ['chat.json', 'child.json', 'myapp.json']);
      const app = await read(dir, 'apps/myapp.json');
      assert.equal(app.id, 'myapp');
      assert.deepEqual(app.name, { en: 'Mine' });
      assert.deepEqual(await list(dir, 'workflows'), ['.history', 'review.json']);
      assert.equal((await read(dir, 'workflows/review.json')).id, 'review');
      assert.deepEqual(ctx.warnings, []);
    });

    it('rewrites the app and workflow references of apps, workflows and agents', async () => {
      assert.deepEqual((await read(dir, 'apps/myapp.json')).workflows, ['review']);
      assert.equal((await read(dir, 'apps/child.json')).parentId, 'myapp');
      const workflow = await read(dir, 'workflows/review.json');
      assert.deepEqual(workflow.nodes[0].config.apps, ['myapp', 'chat']);
      assert.deepEqual(workflow.nodes[1].nodes[0].config.apps, ['myapp']);
      const profile = await read(dir, 'agents/profiles/helper.json');
      assert.deepEqual(profile.apps, ['myapp']);
      assert.equal(profile.workflow.workflowId, 'review');
      assert.deepEqual(profile.workflow.definition.nodes[0].config.apps, ['myapp']);
    });

    it('rewrites prompts, projects and group permissions', async () => {
      assert.equal((await read(dir, 'prompts/summary.json')).appId, 'myapp');
      assert.equal((await read(dir, 'projects/faq.json')).defaultAppId, 'myapp');
      const { groups } = await read(dir, 'config/groups.json');
      assert.deepEqual(groups.users.permissions, { apps: ['myapp', '*'], workflows: ['review'] });
    });

    it('rewrites the start pages, project defaults, A2A skill and OAuth allow lists', async () => {
      assert.deepEqual((await read(dir, 'config/ui.json')).startPage, {
        defaultAppId: 'myapp',
        featuredAppIds: ['myapp', 'chat']
      });
      const platform = await read(dir, 'config/platform.json');
      assert.deepEqual(platform.officeIntegration.startPage, {
        defaultAppId: 'myapp',
        featuredAppIds: ['myapp']
      });
      assert.equal(platform.projects.defaultAppId, 'myapp');
      assert.equal(platform.mcpServer.a2a.defaultSkill, 'workflow__review');
      assert.deepEqual(platform.oauth.cimd.allowedApps, ['myapp']);
      const { clients } = await read(dir, 'config/oauth-clients.json');
      assert.deepEqual(clients.client_1.allowedApps, ['myapp', 'chat']);
    });

    it('rewrites the marketplace installations and leaves other kinds alone', async () => {
      const { installations } = await read(dir, 'config/installations.json');
      assert.deepEqual(installations, {
        'app:myapp': { type: 'app', itemId: 'myapp' },
        'workflow:review': { type: 'workflow', itemId: 'review' },
        'model:GPT': { type: 'model', itemId: 'GPT' }
      });
    });

    it('moves the change history folders', async () => {
      assert.deepEqual(await list(dir, 'data/change-history/app'), ['myapp']);
      assert.deepEqual(await list(dir, 'workflows/.history'), ['review']);
    });
  });

  it('leaves two items whose IDs only differ in case, and the references to them', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'apps/MyApp.json', { id: 'MyApp' });
    await write(dir, 'apps/other.json', { id: 'myapp' });
    await write(dir, 'prompts/summary.json', { id: 'summary', appId: 'MyApp' });
    const ctx = await runTwice(dir);
    assert.deepEqual(await list(dir, 'apps'), ['MyApp.json', 'other.json']);
    assert.equal((await read(dir, 'apps/MyApp.json')).id, 'MyApp');
    assert.equal((await read(dir, 'apps/other.json')).id, 'myapp');
    assert.equal((await read(dir, 'prompts/summary.json')).appId, 'MyApp');
    assert.equal(ctx.warnings.length, 1);
    assert.match(ctx.warnings[0], /apps\/MyApp\.json, apps\/other\.json/);
  });

  it('changes the ID but keeps the file name when another file has the new name', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'apps/MyApp.json', { id: 'MyApp' });
    await write(dir, 'apps/myapp.json', { id: 'something-else' });
    const ctx = await runTwice(dir);
    assert.equal((await read(dir, 'apps/MyApp.json')).id, 'myapp');
    assert.equal((await read(dir, 'apps/myapp.json')).id, 'something-else');
    assert.match(ctx.warnings[0], /Kept the file name apps\/MyApp\.json/);
  });

  it('changes the ID of a file not named after it without renaming the file', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'workflows/legacy.json', { id: 'LegacyFlow' });
    await runTwice(dir);
    assert.deepEqual(await list(dir, 'workflows'), ['legacy.json']);
    assert.equal((await read(dir, 'workflows/legacy.json')).id, 'legacyflow');
  });

  it('leaves an ID that is not valid in lowercase either', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await write(dir, 'apps/bad.json', { id: 'My App' });
    const ctx = await runTwice(dir);
    assert.equal((await read(dir, 'apps/bad.json')).id, 'My App');
    assert.match(ctx.warnings[0], /not valid in lowercase/);
  });

  it('skips a file that is not valid JSON', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
    await fs.mkdir(path.join(dir, 'apps'), { recursive: true });
    await fs.writeFile(path.join(dir, 'apps/broken.json'), '{ nope');
    await write(dir, 'apps/Fine.json', { id: 'Fine' });
    await runTwice(dir);
    assert.deepEqual(await list(dir, 'apps'), ['broken.json', 'fine.json']);
  });
});
