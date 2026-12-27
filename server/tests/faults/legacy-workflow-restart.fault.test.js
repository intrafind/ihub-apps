// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An installation is updated while a run of the old workflow engine waits for
 * a person.
 *
 * No server starts such a run any more, so the test writes the stored run
 * itself, as the version before left it, while the server is down. The next
 * server ends it when it starts: the person finds a failed run that says why,
 * and nothing offers to continue it.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASE_TIMEOUT_MS, SETUP_TIMEOUT_MS, startStack, until } from './harness.mjs';
import { RunSummaryRepository } from '../../services/runtime/RunSummaryRepository.js';
import { ExecutionRegistry } from '../../services/workflow/ExecutionRegistry.js';
import { FilesystemStorageProvider } from '../../storage/providers/filesystem/index.js';
import {
  WORKFLOW_STATE_NAMESPACE,
  WorkflowStateRepository
} from '../../services/workflow/WorkflowStateRepository.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** A workflow of nodes and edges, as an admin built it. */
const WORKFLOW = 'legacy-approval';
const LEGACY_FILE = new URL('../fixtures/legacy-workflows/approval-workflow.json', import.meta.url);
const RUN = 'wf-exec-fault-legacy-waiting';

/** Write the waiting run into the storage of the stopped server. */
async function storeWaitingRun(contentsDir, ownerId) {
  const provider = new FilesystemStorageProvider({
    baseDir: path.join(REPO_ROOT, contentsDir, 'data'),
    flushIntervalMs: 25
  });
  await provider.initialize();
  try {
    const now = new Date().toISOString();
    await new WorkflowStateRepository({
      documents: provider.documents,
      locks: provider.locks
    }).write(
      RUN,
      {
        executionId: RUN,
        workflowId: WORKFLOW,
        status: 'paused',
        currentNodes: ['human-review'],
        completedNodes: ['start'],
        failedNodes: [],
        data: { _workflow: { startedBy: ownerId }, topic: 'Record keeping' },
        history: [],
        checkpoints: [],
        errors: [],
        createdAt: now,
        updatedAt: now,
        startedAt: now
      },
      { ownerId }
    );
    // Its entry in the list of runs.
    const registry = new ExecutionRegistry({
      summaries: new RunSummaryRepository({
        documents: provider.documents,
        locks: provider.locks
      })
    });
    registry.register(RUN, {
      userId: ownerId,
      workflowId: WORKFLOW,
      status: 'paused',
      startedAt: now
    });
    await Promise.all(registry._writes.values());
  } finally {
    await provider.shutdown();
  }
}

describe('a run of the old workflow engine waits when the server is updated', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ seed: { features: { workflows: true } } });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test(
    'the next server ends it with a reason, and neither it nor its workflow starts again',
    { timeout: CASE_TIMEOUT_MS },
    async () => {
      const api = await stack.api();
      const me = await api.get('/api/auth/status');
      const ownerId = me.body.user.id;

      await stack.kill('SIGKILL');
      fs.writeFileSync(
        path.join(REPO_ROOT, stack.contentsDir, 'workflows', `${WORKFLOW}.json`),
        JSON.stringify({ ...JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8')), id: WORKFLOW })
      );
      await storeWaitingRun(stack.contentsDir, ownerId);
      await stack.restart();

      await until(() => stack.stored(WORKFLOW_STATE_NAMESPACE, RUN)?.status === 'failed', {
        what: 'the old run to end',
        timeoutMs: 20_000,
        detail: () => stack.logTail()
      });
      const stored = stack.stored(WORKFLOW_STATE_NAMESPACE, RUN);
      assert.equal(stored.errors.at(-1).type, 'WORKFLOW_FORMAT_REMOVED');
      assert.equal(stored.data.topic, 'Record keeping', 'what it stored stays');

      const read = await api.get(`/api/workflows/executions/${RUN}`);
      assert.equal(read.status, 200, read.text);
      assert.equal(read.body.status, 'failed');

      const restarted = await api.post(`/api/workflows/executions/${RUN}/_restart`, {});
      assert.equal(restarted.status, 409, restarted.text);
      assert.equal(restarted.body.details.reason, 'WORKFLOW_FORMAT_REMOVED');

      const started = await api.post(`/api/workflows/${WORKFLOW}/execute`, {
        initialData: { topic: 'x' }
      });
      assert.equal(started.status, 400, started.text);
      assert.equal(started.body.code, 'WORKFLOW_FORMAT_UNSUPPORTED');
      const listed = await api.get('/api/workflows');
      assert.ok(!JSON.stringify(listed.body).includes(`"id":"${WORKFLOW}"`), 'it is not offered');
    }
  );
});
