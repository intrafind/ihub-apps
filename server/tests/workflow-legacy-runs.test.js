// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a starting server does with the runs the removed workflow engine left
 * unfinished (`services/workflow/legacyRuns.js`): each ends as failed with a
 * reason a person can read, and the question it waited on is gone. Runs of the
 * new engine and finished runs are left alone.
 *
 * Run: node --test server/tests/workflow-legacy-runs.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestStorage, stateRepositoryFor } from './helpers/testStorage.js';
import interactionService from '../services/loop/InteractionService.js';
import runLog from '../services/loop/RunLog.js';
import {
  endLegacyExecutions,
  refuseLegacyAnswers,
  WORKFLOW_FORMAT_REMOVED
} from '../services/workflow/legacyRuns.js';
import { TriggerManager } from '../services/workflow/triggers/TriggerManager.js';
import { isRunnableWorkflow } from '../services/workflow/legacyInventory.js';
import configCache from '../configCache.js';

const OWNER = 'ada';

describe('the unfinished runs of the old engine at the start of a server', () => {
  let storage;
  let repository;
  let updates;
  const registry = { updateStatus: (id, status) => updates.push([id, status]) };

  const put = (executionId, status, extra = {}) =>
    repository.write(
      executionId,
      {
        executionId,
        workflowId: 'old-wf',
        status,
        currentNodes: ['ask'],
        data: { _workflow: { startedBy: OWNER }, draft: 'kept' },
        history: [],
        errors: [],
        createdAt: new Date().toISOString(),
        ...extra
      },
      { ownerId: OWNER }
    );
  const sweep = (options = {}) =>
    endLegacyExecutions({
      repository,
      registry,
      requireSchedulerOwner: false,
      heldByAnotherWorker: () => false,
      ...options
    });

  before(async () => {
    storage = await startTestStorage({ prefix: 'ihub-legacy-runs-' });
    repository = stateRepositoryFor(storage);
  });
  after(async () => {
    await storage.stop();
  });
  beforeEach(() => {
    updates = [];
  });

  it('ends them as failed with the reason and keeps what they stored', async () => {
    await put('wf-exec-paused', 'paused');
    await put('wf-exec-running', 'running');
    await put('wf-child-old', 'pending');
    await put('wf-exec-done', 'completed', { currentNodes: [] });
    await put('wf-exec-steps', 'paused', { engine: 'v2' });

    const result = await sweep();
    assert.deepEqual([...result.ended].sort(), [
      'wf-child-old',
      'wf-exec-paused',
      'wf-exec-running'
    ]);
    assert.deepEqual(result.failed, []);

    const ended = await repository.read('wf-exec-paused');
    assert.equal(ended.status, 'failed');
    assert.ok(ended.completedAt);
    assert.deepEqual(ended.currentNodes, [], 'the page offers no restart');
    assert.equal(ended.errors.at(-1).type, WORKFLOW_FORMAT_REMOVED);
    assert.match(ended.errors.at(-1).message, /old workflow engine, which was removed/);
    assert.equal(ended.data.draft, 'kept');
    assert.ok(updates.some(([id, status]) => id === 'wf-exec-paused' && status === 'failed'));

    assert.equal((await repository.read('wf-exec-done')).status, 'completed');
    assert.equal((await repository.read('wf-exec-steps')).status, 'paused');
    assert.deepEqual((await sweep()).ended, [], 'a second start finds nothing left');
  });

  it('takes its question out of the pending interactions and ends it on the ledger', async () => {
    const runId = 'wf-exec-asks';
    await runLog.startRun({
      runId,
      kind: 'workflow',
      user: { id: OWNER },
      trigger: { type: 'user' },
      refs: { executionId: runId }
    });
    await runLog.flush();
    const question = await interactionService.raise({
      runId,
      kind: 'question',
      origin: 'node',
      prompt: { message: 'Approve?' }
    });
    await put(runId, 'paused');
    assert.ok((await interactionService.listPending()).some(item => item.id === question.id));

    await sweep();
    assert.ok(!(await interactionService.listPending()).some(item => item.id === question.id));
    assert.equal(await runLog.hasEnded(runId), true);
  });

  it('refuses an answer to its question, and lets one of the new engine pass', async () => {
    const unregister = refuseLegacyAnswers();
    try {
      const raise = source =>
        interactionService.raise({
          runId: 'wf-exec-answer',
          kind: 'question',
          origin: 'node',
          prompt: { message: 'Go on?' },
          source: { executionId: 'wf-exec-answer', ...source }
        });
      const old = await raise({ checkpointId: 'cp-1' });
      await assert.rejects(
        interactionService.answer(old.id, { value: 'yes' }, { user: { id: OWNER } }),
        error => error.code === 'CONFLICT' && error.details.reason === WORKFLOW_FORMAT_REMOVED
      );
      assert.ok((await interactionService.listPending()).some(item => item.id === old.id));

      const current = await raise({ nodeId: 'ask' });
      await interactionService.answer(current.id, { value: 'yes' }, { user: { id: OWNER } });
      assert.ok(!(await interactionService.listPending()).some(item => item.id === current.id));
    } finally {
      unregister();
    }
  });

  it('finds a run again whose question could not be withdrawn', async () => {
    await put('wf-exec-retry', 'paused');
    const broken = {
      listPending: async () => {
        throw new Error('storage is away');
      }
    };
    assert.deepEqual((await sweep({ interactions: broken })).failed, ['wf-exec-retry']);
    assert.equal((await repository.read('wf-exec-retry')).status, 'paused');
    assert.deepEqual((await sweep()).ended, ['wf-exec-retry']);
    assert.equal((await repository.read('wf-exec-retry')).status, 'failed');
  });

  it('leaves a run another worker still holds, and does nothing on a worker that is not the owner', async () => {
    await put('wf-exec-held', 'running');
    assert.deepEqual((await sweep({ heldByAnotherWorker: () => true })).ended, []);
    assert.deepEqual((await sweep({ requireSchedulerOwner: true })).ended, []);
    assert.equal((await repository.read('wf-exec-held')).status, 'running');
  });
});

describe('a workflow of nodes and edges is not offered', () => {
  const LEGACY = { id: 'old', name: { en: 'Old' }, nodes: [], edges: [] };
  const STEPS = { id: 'new', name: { en: 'New' }, schemaVersion: 2, steps: [] };

  it('counts as switched off wherever a workflow is offered', () => {
    assert.equal(isRunnableWorkflow(STEPS), true);
    assert.equal(isRunnableWorkflow({ ...STEPS, enabled: false }), false);
    assert.equal(isRunnableWorkflow(LEGACY), false);
    assert.equal(isRunnableWorkflow(null), false);
    configCache.setCacheEntry('config/workflows.json', [LEGACY, STEPS]);
    try {
      const ids = all => configCache.getWorkflows(all).data.map(w => w.id);
      assert.deepEqual(ids(false), ['new']);
      assert.deepEqual(ids(true), ['old', 'new']);
    } finally {
      configCache.setCacheEntry('config/workflows.json', []);
    }
  });

  it('gets no webhook', () => {
    const manager = new TriggerManager();
    const triggers = [{ id: 't', type: 'webhook', secret: 'a-secret-of-sixteen' }];
    manager.registerWorkflowTriggers({ ...LEGACY, triggers });
    assert.equal(manager.getActiveTriggers().length, 0);
    manager.registerWorkflowTriggers({ ...STEPS, triggers });
    assert.equal(manager.getActiveTriggers().length, 1);
  });
});
