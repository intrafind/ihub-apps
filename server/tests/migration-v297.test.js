// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V297 specs — old default workflows that iHub's own migrations
 * changed are replaced too. Each variant is the shipped file
 * (`fixtures/legacy-workflows/`) with what those migrations left different in it.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { up as v295 } from '../migrations/V295__rebuilt_workflows_take_over_old_ids.js';
import { up, version } from '../migrations/V297__replace_workflows_changed_by_migrations.js';
import { list, makeCtx, read, runTwice, snapshot, write } from './helpers/migrationFsContext.js';

const LEGACY = new URL('./fixtures/legacy-workflows/', import.meta.url);
const DEFAULTS = new URL('../defaults/workflows/', import.meta.url);
const readUrl = url => JSON.parse(fs.readFileSync(url, 'utf8'));
const legacy = id => readUrl(new URL(`${id}.json`, LEGACY));
const shipped = id => readUrl(new URL(`${id}.json`, DEFAULTS));

/** V195 and V204 with a Brave key: the workflow names that engine. */
const withBrave = holder => {
  holder.integrations = { brave: { actions: ['search'] } };
};

const VARIANTS = {
  'knowledge-qa, its project linked by V174': workflow => {
    workflow.projects[0] = { id: 'documentation', mode: 'auto', write: false };
    workflow.projects[1].write = false;
  },
  'research-assistant with a Brave key': workflow => withBrave(workflow.nodes[2].config),
  'research-assistant from 5.5.38 or older with a Brave key': workflow => {
    withBrave(workflow.nodes[2].config);
    workflow.nodes[4].config.outputMapping = {
      plan: '$.researchPlan',
      report: '$.finalReport',
      searchResults: '$.searchResults'
    };
  },
  'claude-style-agent with a Brave key': workflow => {
    withBrave(workflow.nodes[2].config);
    withBrave(workflow.nodes[3].config);
  },
  'claude-style-agent-phased with a Brave key': workflow => {
    withBrave(workflow.nodes[2].config.taskTemplate);
    withBrave(workflow.nodes[4].config);
  },
  'corpus-analysis-decomposed-v2, an edge named by V153': workflow => {
    workflow.edges[6].id = 'e-unwrap-corpus-accumulator-analyse-documents';
  },
  'stellungnahmen-review-ifinder from 5.4.2': workflow => {
    workflow.nodes[6].config.maxTokens = 1000;
  }
};
const TWINS = {
  'knowledge-qa': 'knowledge-qa-steps',
  'research-assistant': 'research-assistant-steps',
  'claude-style-agent': 'checked-task',
  'claude-style-agent-phased': 'planned-research'
};
const TARGETS = {
  'corpus-analysis-decomposed-v2': 'corpus-analysis',
  'stellungnahmen-review-ifinder': 'law-consultation-ifinder'
};

const variantOf = name => {
  const id = name.split(/[ ,]/)[0];
  const workflow = legacy(id);
  VARIANTS[name](workflow);
  return { id, workflow };
};

let baseDir;
const newDir = () => fsp.mkdtemp(path.join(baseDir, 'case-'));

describe('migration V297 — workflows that iHub’s own migrations changed', () => {
  before(async () => {
    baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v297-'));
  });
  after(async () => {
    await fsp.rm(baseDir, { recursive: true, force: true });
  });

  it('has version 297', () => assert.equal(version, '297'));

  for (const name of Object.keys(VARIANTS)) {
    it(`replaces ${name}, which V295 leaves`, async () => {
      const { id, workflow } = variantOf(name);
      const dir = await newDir();
      const file = `workflows/${id}.json`;
      await write(dir, file, workflow);
      await write(dir, 'apps/chat.json', { id: 'chat', workflows: [id] });

      await v295(makeCtx(dir));
      assert.deepEqual(await read(dir, file), workflow, 'V295 does not know this variant');

      await runTwice(up, dir);
      const app = await read(dir, 'apps/chat.json');
      if (TARGETS[id]) {
        assert.deepEqual(await list(dir, 'workflows'), []);
        assert.deepEqual(app.workflows, [TARGETS[id]]);
      } else {
        assert.deepEqual(await read(dir, file), shipped(id));
        assert.deepEqual(app.workflows, [id]);
      }
    });
  }

  it('keeps a second copy that an admin changed', async () => {
    const { workflow } = variantOf('knowledge-qa, its project linked by V174');
    const dir = await newDir();
    await write(dir, 'workflows/knowledge-qa.json', workflow);
    // The copy as 5.8 shipped it: the rebuilt content under its own id.
    const twin = { ...shipped('knowledge-qa'), id: TWINS['knowledge-qa'], name: { en: 'Ours' } };
    await write(dir, `workflows/${twin.id}.json`, twin);
    await runTwice(up, dir);
    assert.deepEqual(await list(dir, 'workflows'), [
      'knowledge-qa-steps.json',
      'knowledge-qa.json'
    ]);
    assert.deepEqual(await read(dir, `workflows/${twin.id}.json`), twin, 'a changed copy stays');
  });

  it('leaves a workflow somebody changed, and one from the marketplace', async () => {
    const changed = variantOf('stellungnahmen-review-ifinder from 5.4.2').workflow;
    changed.nodes[0].config.defaults = { filter: ['sourceLocations.label:ours'] };
    const installed = variantOf('knowledge-qa, its project linked by V174').workflow;
    const dir = await newDir();
    await write(dir, 'workflows/stellungnahmen-review-ifinder.json', changed);
    await write(dir, 'workflows/knowledge-qa.json', installed);
    await write(dir, 'config/installations.json', {
      installations: { 'workflow:knowledge-qa': { type: 'workflow', itemId: 'knowledge-qa' } }
    });
    const untouched = await snapshot(dir);
    await runTwice(up, dir);
    assert.deepEqual(await snapshot(dir), untouched);
  });
});
