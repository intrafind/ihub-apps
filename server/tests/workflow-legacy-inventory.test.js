// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The legacy workflow inventory: which workflow files still use the old node
 * types, where they came from and what points at them; the legacy label of
 * workflows and runs; what a workflow uses, as the marketplace shows it; the
 * version gate of a marketplace workflow.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildLegacyInventory,
  isLegacyWorkflow,
  legacyNodeTypesOf,
  referencesTo,
  withLegacyLabel,
  withLegacyRunLabel,
  workflowFormatOf,
  workflowUsesOf
} from '../services/workflow/legacyInventory.js';
import { readShippedWorkflowIds } from '../services/workflow/shippedWorkflows.js';
import { assertCompatible } from '../services/marketplace/ContentInstaller.js';

const legacyDefault = {
  id: 'knowledge-qa',
  name: { en: 'Knowledge Q&A' },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'ask', type: 'prompt', config: { tools: ['webSearch'] } },
    { id: 'end', type: 'end' }
  ],
  edges: [],
  chatIntegration: { enabled: true }
};

const legacySelfBuilt = {
  id: 'Team-Digest',
  name: { en: 'Team digest' },
  enabled: false,
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'fetch', type: 'tool', config: { toolId: 'iFinder_getContent' } },
    { id: 'loop', type: 'loop' },
    { id: 'end', type: 'end' }
  ],
  edges: [],
  triggers: [
    { id: 't1', type: 'schedule', cron: '0 8 * * 1' },
    { id: 't2', type: 'webhook' },
    { id: 't3', type: 'schedule', cron: '0 8 * * 5' }
  ]
};

const steps = {
  id: 'river-report',
  schemaVersion: 2,
  name: { en: 'River report' },
  steps: [
    { id: 'start', kind: 'start' },
    { id: 'find', kind: 'find-documents', source: 'ifinder', queries: ['rivers'] },
    { id: 'post', kind: 'action', action: 'jira.create-issue' },
    { id: 'answer', kind: 'agent-step', instructions: 'Answer', tools: ['webSearch'] },
    { id: 'report', kind: 'write-result', name: 'report.md', template: '# Rivers' }
  ]
};

const broken = { id: 'half-moved', schemaVersion: 2, steps: [], nodes: [] };

const apps = [
  { id: 'helpdesk', tools: ['workflow_knowledge-qa', 'webSearch'], workflows: ['KNOWLEDGE-QA'] },
  { id: 'research', workflows: ['knowledge-qa'] },
  { id: 'digest', tools: ['workflow_team-digest'], workflows: ['team-digest'] },
  { id: 'tool-only', tools: ['workflow_knowledge-qa'] },
  { id: 'unrelated', tools: ['webSearch'] },
  { notAnApp: true }
];

const entries = [
  { key: 'knowledge-qa', data: legacyDefault },
  { key: 'team-digest', data: legacySelfBuilt },
  { key: 'river-report', data: steps },
  { key: 'half-moved', data: broken },
  { key: 'not-a-workflow', data: ['an', 'array'] }
];

test('a file is a steps, a legacy or a broken workflow', () => {
  assert.equal(workflowFormatOf(steps), 'steps');
  assert.equal(workflowFormatOf(legacyDefault), 'legacy');
  assert.equal(workflowFormatOf(broken), 'broken');
  assert.equal(workflowFormatOf({ schemaVersion: 3, steps: [] }), 'broken');
  assert.equal(workflowFormatOf(null), 'broken');
  assert.equal(workflowFormatOf([]), 'broken');
  assert.equal(isLegacyWorkflow(legacyDefault), true);
  assert.equal(isLegacyWorkflow(steps), false);
  assert.equal(isLegacyWorkflow(broken), false);
});

test('the old node types of a legacy workflow, each once and sorted', () => {
  assert.deepEqual(legacyNodeTypesOf(legacySelfBuilt), ['end', 'loop', 'start', 'tool']);
  assert.deepEqual(legacyNodeTypesOf(steps), []);
});

test('the inventory lists the legacy and the broken files, with origin and what points at them', () => {
  const { items, totals } = buildLegacyInventory({
    entries,
    apps,
    defaultIds: ['knowledge-qa', 'river-report'],
    marketplaceIds: []
  });
  assert.deepEqual(totals, { steps: 1, legacy: 2, broken: 2 });
  assert.deepEqual(
    items.map(item => [item.file, item.format]),
    [
      ['knowledge-qa', 'legacy'],
      ['team-digest', 'legacy'],
      ['half-moved', 'broken'],
      ['not-a-workflow', 'broken']
    ]
  );

  const [qa, digest, half, notWorkflow] = items;
  assert.equal(qa.origin, 'default');
  assert.equal(qa.enabled, true);
  assert.deepEqual(qa.nodeTypes, ['end', 'prompt', 'start']);
  assert.deepEqual(qa.references, {
    schedules: 0,
    webhooks: 0,
    chatTool: true,
    // With chat integration on, an app that lists it calls it as a tool and
    // can mention it; a tool id alone in `tools` reaches nothing.
    apps: [
      { id: 'helpdesk', via: ['tool', 'mention'] },
      { id: 'research', via: ['tool', 'mention'] }
    ]
  });
  assert.equal(qa.problem, undefined);

  assert.equal(digest.origin, 'custom');
  assert.equal(digest.enabled, false);
  assert.deepEqual(digest.references, {
    schedules: 2,
    webhooks: 1,
    chatTool: false,
    // Chat integration off: the app lists it, but cannot reach it.
    apps: [{ id: 'digest', via: ['listed'] }]
  });

  assert.equal(half.id, 'half-moved');
  assert.match(half.problem, /cannot also have nodes or edges/);
  assert.equal(notWorkflow.id, null);
  assert.equal(notWorkflow.problem, 'The file does not hold a workflow');
});

test('a workflow installed from a marketplace counts as such, also when iHub ships one of that id', () => {
  const { items } = buildLegacyInventory({
    entries: [{ key: 'knowledge-qa', data: legacyDefault }],
    defaultIds: ['knowledge-qa'],
    marketplaceIds: ['Knowledge-QA']
  });
  assert.equal(items[0].origin, 'marketplace');
});

test('references of a workflow without an id name no app', () => {
  assert.deepEqual(referencesTo({ triggers: 'not a list' }, apps), {
    schedules: 0,
    webhooks: 0,
    chatTool: false,
    apps: []
  });
});

test('the admin list labels legacy workflows and leaves the definitions unchanged', () => {
  const labelled = withLegacyLabel([legacyDefault, steps]);
  assert.deepEqual(
    labelled.map(w => [w.id, w.legacy]),
    [
      ['knowledge-qa', true],
      ['river-report', false]
    ]
  );
  assert.equal('legacy' in legacyDefault, false);
  assert.deepEqual(withLegacyLabel(null), []);
});

test('a run is legacy unless the new engine started it or its workflow is a steps workflow', () => {
  const runs = withLegacyRunLabel(
    [
      { executionId: 'a', workflowId: 'knowledge-qa' },
      { executionId: 'b', workflowId: 'River-Report' },
      { executionId: 'c', workflowId: 'knowledge-qa', engine: 'v2' },
      { executionId: 'd', workflowId: 'deleted-workflow' }
    ],
    [legacyDefault, steps]
  );
  assert.deepEqual(
    runs.map(run => [run.executionId, run.legacy]),
    [
      ['a', true],
      ['b', false],
      ['c', false],
      ['d', true]
    ]
  );
});

test('what a steps workflow uses: actions, places it searches, results it writes', () => {
  assert.deepEqual(workflowUsesOf(steps), {
    format: 'steps',
    actions: ['jira.create-issue', 'webSearch'],
    sources: ['ifinder'],
    results: ['report.md'],
    nodeTypes: []
  });
});

test('what a legacy workflow uses: its tools and its node types', () => {
  assert.deepEqual(workflowUsesOf(legacySelfBuilt), {
    format: 'legacy',
    actions: ['iFinder_getContent'],
    sources: [],
    results: [],
    nodeTypes: ['end', 'loop', 'start', 'tool']
  });
  assert.deepEqual(workflowUsesOf(broken).actions, []);
});

test('the shipped workflow ids are read from the defaults directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-workflows-'));
  try {
    fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify({ id: 'beta' }));
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ name: 'no id' }));
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored');
    assert.deepEqual(await readShippedWorkflowIds({ dir }), ['a', 'beta']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(await readShippedWorkflowIds({ dir: path.join(dir, 'gone') }), []);

  const shipped = await readShippedWorkflowIds();
  assert.ok(shipped.includes('knowledge-qa'));
  assert.ok(shipped.includes('law-consultation-upload'));
});

test('a marketplace workflow outside the server version range is refused; one without a range is not', () => {
  assert.throws(
    () => assertCompatible('workflow', 'approval-workflow', { compatibility: { ihub: '<1.0.0' } }),
    error => error.code === 'INCOMPATIBLE_IHUB_VERSION' && /needs iHub <1\.0\.0/.test(error.message)
  );
  assert.doesNotThrow(() => assertCompatible('workflow', 'approval-workflow', {}));
  assert.doesNotThrow(() =>
    assertCompatible('workflow', 'approval-workflow', { compatibility: { ihub: '>=1.0.0' } })
  );
});

test('only `workflows` of an app points at a workflow, and only with chat integration on', () => {
  const app = { id: 'a', tools: ['workflow_x'], workflows: ['x'] };
  assert.deepEqual(referencesTo({ id: 'x', chatIntegration: { enabled: true } }, [app]).apps, [
    { id: 'a', via: ['tool', 'mention'] }
  ]);
  assert.deepEqual(referencesTo({ id: 'x' }, [app]).apps, [{ id: 'a', via: ['listed'] }]);
  assert.deepEqual(referencesTo({ id: 'x' }, [{ id: 'b', tools: ['workflow_x'] }]).apps, []);
});
