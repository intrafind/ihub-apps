// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Workflows of nodes and edges have no code node type any more: their schema
 * rejects it, and no workflow that was shipped in that format uses one. The
 * old corpus-analysis workflows collect documents with the transform
 * node's `append` operation instead.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';

const legacyDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'legacy-workflows'
);
const legacyWorkflows = readdirSync(legacyDir)
  .filter(file => file.endsWith('.json'))
  .map(file => ({
    file,
    workflow: JSON.parse(readFileSync(path.join(legacyDir, file), 'utf8'))
  }));

const allNodes = nodes => (nodes || []).flatMap(node => [node, ...allNodes(node?.config?.body)]);

describe('workflow code node', () => {
  it('is rejected by the workflow schema', () => {
    const workflow = structuredClone(
      legacyWorkflows.find(({ file }) => file === 'corpus-analysis-decomposed.json').workflow
    );
    workflow.nodes.find(node => node.id === 'accumulate-corpus').type = 'code';
    const result = workflowConfigSchema.safeParse(workflow);
    assert.equal(result.success, false);
    assert.ok(result.error.issues.some(issue => issue.path.includes('type')));
  });

  it('is not used by any of the old default workflows', () => {
    for (const { file, workflow } of legacyWorkflows) {
      assert.deepEqual(
        allNodes(workflow.nodes).filter(node => node.type === 'code'),
        [],
        `${file} has a code node`
      );
    }
  });

  it('leaves the corpus-analysis workflows valid, collecting documents with append', () => {
    for (const file of ['corpus-analysis-decomposed.json', 'corpus-analysis-decomposed-v2.json']) {
      const { workflow } = legacyWorkflows.find(entry => entry.file === file);
      const result = workflowConfigSchema.safeParse(workflow);
      assert.ok(result.success, `${file}: ${JSON.stringify(result.error?.issues?.slice(0, 3))}`);

      const ids = new Set(allNodes(workflow.nodes).map(node => node.id));
      for (const edge of workflow.edges) {
        assert.ok(
          ids.has(edge.source) && ids.has(edge.target),
          `${file}: dangling edge ${edge.id}`
        );
      }
      const accumulator = allNodes(workflow.nodes).find(node => node.id === 'accumulate-corpus');
      assert.equal(accumulator.type, 'transform');
      assert.deepEqual(accumulator.config.operations, [{ append: '_corpus', to: '_corpusAll' }]);
    }
  });
});
