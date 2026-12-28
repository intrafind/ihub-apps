// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V295 specs — the rebuilt default workflows take over the ids of
 * the workflows on nodes and edges they replace (#3784). The old files are
 * the ones iHub shipped (`fixtures/legacy-workflows/`).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  fingerprint,
  up,
  version
} from '../migrations/V295__rebuilt_workflows_take_over_old_ids.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { list, makeCtx, read, runTwice, snapshot, write } from './helpers/migrationFsContext.js';

const LEGACY = new URL('./fixtures/legacy-workflows/', import.meta.url);
const DEFAULTS = new URL('../defaults/workflows/', import.meta.url);
const readUrl = url => JSON.parse(fs.readFileSync(url, 'utf8'));
const legacy = id => readUrl(new URL(`${id}.json`, LEGACY));
const shipped = id => readUrl(new URL(`${id}.json`, DEFAULTS));
const idsIn = url => fs.readdirSync(url).map(name => name.replace(/\.json$/, ''));

const TRIGGER = {
  id: 'nightly',
  type: 'schedule',
  cron: '0 6 * * *',
  enabled: true,
  owner: { id: 'ada' },
  ownerSeal: 'sealed-for-this-id'
};

let baseDir;
const newDir = () => fsp.mkdtemp(path.join(baseDir, 'case-'));

/** An installation with these workflows, by id. */
async function install(workflows) {
  const dir = await newDir();
  for (const [id, workflow] of Object.entries(workflows)) {
    await write(dir, `workflows/${id}.json`, workflow);
  }
  return dir;
}

describe('migration V295 — rebuilt workflows take over the old ids', () => {
  before(async () => {
    baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v295-'));
  });
  after(async () => {
    await fsp.rm(baseDir, { recursive: true, force: true });
  });

  it('has version 295', () => assert.equal(version, '295'));

  it('an installation with every old default ends with exactly the new ones', async () => {
    const dir = await newDir();
    // The missing new defaults are copied before the migrations run.
    for (const id of idsIn(DEFAULTS)) await write(dir, `workflows/${id}.json`, shipped(id));
    for (const id of idsIn(LEGACY)) await write(dir, `workflows/${id}.json`, legacy(id));
    const ctx = await runTwice(up, dir);
    assert.deepEqual(
      await list(dir, 'workflows'),
      idsIn(DEFAULTS)
        .map(id => `${id}.json`)
        .sort()
    );
    for (const id of idsIn(DEFAULTS)) {
      const workflow = await read(dir, `workflows/${id}.json`);
      assert.deepEqual(workflow, shipped(id), id);
      assert.equal(workflowConfigSchema.safeParse(workflow).success, true, id);
    }
    assert.deepEqual(ctx.warnings, []);
  });

  it('leaves a changed workflow alone and says so', async () => {
    const changed = legacy('knowledge-qa');
    changed.nodes[1].config.system = { en: 'Our own words.' };
    const folded = { ...legacy('corpus-analysis-direct'), name: { en: 'Ours' } };
    const dir = await install({ 'knowledge-qa': changed, 'corpus-analysis-direct': folded });
    const before = await snapshot(dir);
    const ctx = await runTwice(up, dir);
    assert.deepEqual(await snapshot(dir), before);
    assert.equal(ctx.warnings.length, 2);
  });

  it('leaves a workflow from the marketplace alone', async () => {
    const dir = await install({ 'knowledge-qa': legacy('knowledge-qa') });
    await write(dir, 'config/installations.json', {
      installations: { 'workflow:knowledge-qa': { type: 'workflow', itemId: 'knowledge-qa' } }
    });
    const before = await snapshot(dir);
    await runTwice(up, dir);
    assert.deepEqual(await snapshot(dir), before);
  });

  it('keeps a workflow switched off, and switches on the one shipped as off', async () => {
    const dir = await install({
      'knowledge-qa': { ...legacy('knowledge-qa'), enabled: false },
      'claude-style-agent': legacy('claude-style-agent')
    });
    await runTwice(up, dir);
    assert.equal((await read(dir, 'workflows/knowledge-qa.json')).enabled, false);
    assert.equal((await read(dir, 'workflows/claude-style-agent.json')).enabled, true);
  });

  it('keeps triggers with their id, and names their start data as the new workflow does', async () => {
    const trigger = { ...TRIGGER, initialData: { userQuestion: 'Why?', topicSeeds: 'a', x: 1 } };
    const dir = await install({
      'approval-workflow': {
        ...legacy('approval-workflow'),
        triggers: [{ ...TRIGGER, initialData: { topic: 'Lakes' } }]
      },
      'corpus-analysis-direct': { ...legacy('corpus-analysis-direct'), triggers: [trigger] },
      'corpus-analysis': shipped('corpus-analysis')
    });
    await runTwice(up, dir);
    const approval = await read(dir, 'workflows/approval-workflow.json');
    assert.equal(approval.schemaVersion, 2);
    assert.deepEqual(approval.triggers, [{ ...TRIGGER, initialData: { topic: 'Lakes' } }]);
    // Folded into corpus-analysis, but a schedule belongs to the id: it keeps its own file.
    const corpus = await read(dir, 'workflows/corpus-analysis-direct.json');
    assert.equal(corpus.id, 'corpus-analysis-direct');
    assert.deepEqual(corpus.steps, shipped('corpus-analysis').steps);
    assert.deepEqual(corpus.triggers, [
      { ...TRIGGER, initialData: { question: 'Why?', topics: 'a' } }
    ]);
  });

  it('points references at the workflow that is left', async () => {
    const dir = await install({ 'iterative-research-auto': legacy('iterative-research-auto') });
    await write(dir, 'apps/chat.json', {
      id: 'chat',
      workflows: ['iterative-research-auto', 'autonomous-research', 'mine']
    });
    await write(dir, 'config/groups.json', {
      groups: { users: { permissions: { apps: ['*'], workflows: ['iterative-research-auto'] } } }
    });
    await write(dir, 'agents/profiles/helper.json', {
      id: 'helper',
      workflow: { ref: 'external', workflowId: 'iterative-research-auto' }
    });
    await write(dir, 'config/platform.json', {
      mcpServer: { a2a: { defaultSkill: 'workflow__iterative-research-auto' } }
    });
    await runTwice(up, dir);
    assert.deepEqual(await list(dir, 'workflows'), []);
    assert.deepEqual((await read(dir, 'apps/chat.json')).workflows, [
      'autonomous-research',
      'mine'
    ]);
    const groups = await read(dir, 'config/groups.json');
    assert.deepEqual(groups.groups.users.permissions.workflows, ['autonomous-research']);
    const profile = await read(dir, 'agents/profiles/helper.json');
    assert.equal(profile.workflow.workflowId, 'autonomous-research');
    const platform = await read(dir, 'config/platform.json');
    assert.equal(platform.mcpServer.a2a.defaultSkill, 'workflow__autonomous-research');
  });

  it('skips a file that is not JSON', async () => {
    const dir = await install({ 'knowledge-qa': legacy('knowledge-qa') });
    await fsp.writeFile(path.join(dir, 'workflows/approval-workflow.json'), '{ broken');
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.equal((await read(dir, 'workflows/knowledge-qa.json')).schemaVersion, 2);
    assert.match(ctx.warnings.join('\n'), /approval-workflow/);
  });

  it('a fingerprint ignores the switch, the triggers and the order of keys', () => {
    const { id, ...rest } = legacy('knowledge-qa');
    assert.equal(
      fingerprint({ ...rest, id, enabled: false, triggers: [TRIGGER] }),
      fingerprint(legacy('knowledge-qa'))
    );
  });
});
