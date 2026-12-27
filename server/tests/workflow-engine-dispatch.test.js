// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The dispatch between the two workflow engines (#3788 PR 0, #3784):
 *
 * - a workflow with `schemaVersion: 2` starts on the new engine, any other on
 *   the legacy engine, and nothing in a request or in the start data selects
 *   the engine;
 * - afterwards the `engine` field of the stored state picks the engine;
 * - the new engine records an execution with `engine: 'v2'` and, with no
 *   step to run, ends it at once, without a definition in its start data;
 * - executions of both engines coexist in one state storage: retention, the
 *   orphan sweep, boot recovery and cancel act on each correctly;
 * - no code outside `startWorkflow.js` starts an engine.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import {
  WorkflowStateRepository,
  workflowStateOwnerId
} from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { RunSummaryRepository } from '../services/runtime/RunSummaryRepository.js';
import { sweepWorkflowStates } from '../services/workflow/workflowRetention.js';
import { sweepOrphanedExecutions } from '../services/workflow/orphanSweeper.js';
import { resumeInterruptedRuns } from '../services/workflow/resumeManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { createBootResume } from '../services/workflow/bootResume.js';
import {
  ENGINE_V2,
  WorkflowEngineV2,
  isV2State,
  isV2Workflow
} from '../services/workflow/v2/engine.js';
import {
  engineForExecution,
  engineForState,
  engineForWorkflow,
  engineKindOf,
  startUnsavedWorkflow,
  startWorkflow
} from '../services/workflow/startWorkflow.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DAY_MS = 24 * 60 * 60 * 1000;
const OWNER = 'ada';

const LEGACY_WORKFLOW = Object.freeze({
  id: 'legacy-wf',
  name: { en: 'Legacy' },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'end', type: 'end' }
  ],
  edges: [{ id: 'e1', source: 'start', target: 'end' }]
});
const V2_WORKFLOW = Object.freeze({
  id: 'new-wf',
  name: { en: 'New' },
  schemaVersion: 2,
  steps: []
});

/** A fake engine that records what it was asked. */
function fakeEngine(name) {
  const calls = [];
  return {
    name,
    calls,
    start: async (workflow, data, options) => {
      calls.push({ op: 'start', workflow, data, options });
      return { executionId: `${name}-exec`, status: 'pending' };
    },
    getState: async () => null,
    cancelAnywhere: async (id, reason) => {
      calls.push({ op: 'cancelAnywhere', id, reason });
      return { executionId: id, status: 'cancelled' };
    }
  };
}

/** A ledger and an event sink that record instead of writing. */
function recorders() {
  const events = [];
  const ledger = [];
  const registry = [];
  return {
    events,
    ledger,
    registry,
    deps: {
      events: { emit: (_channel, payload) => events.push(payload) },
      ledger: {
        startRun: async run => ledger.push({ op: 'start', run }),
        endRun: (runId, end) => ledger.push({ op: 'end', runId, end })
      },
      registry: () => ({
        updateStatus: (id, status) => registry.push({ id, status })
      }),
      controller: async () => ({ startControllerRun }),
      evidence: async () => null,
      jobs: async () => null
    }
  };
}

/** A state manager over a scratch filesystem store; removed after `fn`. */
async function withStore(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-dispatch-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const repository = new WorkflowStateRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet
  });
  const runSummaries = new RunSummaryRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet
  });
  const stateManager = new StateManager({ repository });
  const definitions = new DefinitionStore({ documents: () => provider.documents });
  const stepStates = new StepStateStore({ documents: () => provider.documents });
  try {
    await fn({ repository, runSummaries, stateManager, definitions, stepStates });
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/** A stored execution state as the legacy engine writes it. */
function legacyState(executionId, status, overrides = {}) {
  const now = new Date().toISOString();
  return {
    executionId,
    workflowId: LEGACY_WORKFLOW.id,
    status,
    currentNodes: [],
    completedNodes: [],
    failedNodes: [],
    data: { _workflow: { startedBy: OWNER } },
    history: [],
    checkpoints: [],
    errors: [],
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: status === WorkflowStatus.RUNNING ? null : now,
    ...overrides
  };
}

/** Run the deferred end of a start now. */
const runNow = fn => fn();

describe('which engine runs a workflow', () => {
  it('runs schemaVersion 2 on the new engine and everything else on the legacy engine', () => {
    assert.equal(engineKindOf(V2_WORKFLOW), 'v2');
    assert.equal(engineKindOf(LEGACY_WORKFLOW), 'legacy');
    assert.equal(engineKindOf({ ...LEGACY_WORKFLOW, schemaVersion: '2' }), 'legacy');
    assert.equal(engineKindOf({ ...LEGACY_WORKFLOW, schemaVersion: 1 }), 'legacy');
    assert.equal(engineKindOf(null), 'legacy');
    assert.equal(isV2Workflow(V2_WORKFLOW), true);
  });

  it('picks the engine of an execution from the engine field of its state', () => {
    const engines = { legacy: fakeEngine('legacy'), v2: fakeEngine('v2') };
    assert.equal(engineForState({ engine: ENGINE_V2 }, engines), engines.v2);
    assert.equal(engineForState({}, engines), engines.legacy);
    assert.equal(engineForState(null, engines), engines.legacy);
    assert.equal(engineForState({ engine: 'legacy' }, engines), engines.legacy);
    assert.equal(engineForWorkflow(V2_WORKFLOW, engines), engines.v2);
    assert.equal(isV2State({ engine: ENGINE_V2 }), true);
  });

  it('starts each workflow on its engine; options and start data do not choose', async () => {
    const engines = { legacy: fakeEngine('legacy'), v2: fakeEngine('v2') };
    await startWorkflow(V2_WORKFLOW, { input: 'x' }, { user: { id: OWNER } }, engines);
    await startWorkflow(
      LEGACY_WORKFLOW,
      { schemaVersion: 2, engine: ENGINE_V2 },
      { engine: ENGINE_V2, schemaVersion: 2 },
      engines
    );
    assert.deepEqual(
      engines.v2.calls.map(c => c.workflow.id),
      [V2_WORKFLOW.id]
    );
    assert.deepEqual(
      engines.legacy.calls.map(c => c.workflow.id),
      [LEGACY_WORKFLOW.id]
    );
  });

  it('asks the stored state which engine an execution belongs to', async () => {
    const engines = { legacy: fakeEngine('legacy'), v2: fakeEngine('v2') };
    engines.legacy.getState = async id => (id === 'new' ? { engine: ENGINE_V2 } : { status: 'x' });
    assert.equal(await engineForExecution('new', engines), engines.v2);
    assert.equal(await engineForExecution('old', engines), engines.legacy);
  });
});

describe('the new engine without steps', () => {
  it('records an execution with engine v2 and ends it at once', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const { events, ledger, registry, deps } = recorders();
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: fn => (finish = fn)
      });

      const started = await engine.start(
        V2_WORKFLOW,
        { input: 'hello', _workflowDefinition: { nodes: ['smuggled'] }, _chatId: 'claimed' },
        { user: { id: OWNER } }
      );
      assert.equal(started.engine, ENGINE_V2);
      assert.equal(started.status, WorkflowStatus.RUNNING);
      assert.equal(started.data.input, 'hello');
      assert.equal('_workflowDefinition' in started.data, false);
      assert.equal('_chatId' in started.data, false);
      assert.equal(started.data._workflow.startedBy, OWNER);
      assert.deepEqual(started.data._workflow.name, V2_WORKFLOW.name, 'the page heading');
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start']
      );

      await finish();
      const stored = await repository.read(started.executionId);
      assert.equal(stored.engine, ENGINE_V2);
      assert.equal(stored.status, WorkflowStatus.COMPLETED);
      assert.equal(workflowStateOwnerId(stored), OWNER);
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start', 'workflow.complete']
      );
      assert.equal(events[1].chatId, started.executionId);
      assert.deepEqual(registry, [{ id: started.executionId, status: WorkflowStatus.COMPLETED }]);
      assert.deepEqual(
        ledger.map(entry => entry.op),
        ['start', 'end']
      );
      assert.equal(ledger[0].run.runId, started.executionId);
      assert.equal(ledger[0].run.kind, 'workflow');
    });
  });

  it('refuses a legacy workflow, a file it cannot run and an unsafe execution id', async () => {
    await withStore(async ({ stateManager, definitions, stepStates }) => {
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: runNow
      });
      await assert.rejects(engine.start(LEGACY_WORKFLOW), { code: 'WORKFLOW_ENGINE_MISMATCH' });
      // A version 2 file that skipped the save: nodes, edges, or a step kind it does not know.
      for (const extra of [
        { nodes: LEGACY_WORKFLOW.nodes },
        { edges: [] },
        {
          steps: [
            { id: 'start', kind: 'start' },
            { id: 'x', kind: 'code' }
          ]
        },
        { steps: { start: { kind: 'start' } } },
        { steps: undefined }
      ]) {
        await assert.rejects(engine.start({ ...V2_WORKFLOW, ...extra }), {
          code: 'WORKFLOW_FORMAT_UNSUPPORTED'
        });
      }
      await assert.rejects(engine.start(V2_WORKFLOW, {}, { executionId: '../x' }), {
        code: 'INVALID_EXECUTION_ID'
      });
    });
  });

  it('keeps the chat refs the server gives', async () => {
    await withStore(async ({ stateManager, definitions, stepStates }) => {
      const { ledger, deps } = recorders();
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: () => {}
      });
      const state = await engine.start(
        V2_WORKFLOW,
        {},
        { user: { id: OWNER }, executionId: 'run-1', chat: { chatId: 'chat-1', appId: 'app-1' } }
      );
      assert.equal(state.executionId, 'run-1');
      assert.equal(state.data._chatId, 'chat-1');
      assert.equal(state.data._appId, 'app-1');
      assert.deepEqual(ledger[0].run.trigger, { type: 'tool', source: 'chat' });
      assert.equal(ledger[0].run.refs.chatId, 'chat-1');
    });
  });

  it('keeps the owner of an execution from the start, not from the start data', async () => {
    await withStore(async ({ stateManager, definitions, stepStates }) => {
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: () => {}
      });
      const state = await engine.start(
        V2_WORKFLOW,
        { _agent: { profileId: 'someone-else' }, topic: 'x' },
        { user: { id: OWNER } }
      );
      assert.equal(state.data._agent, undefined);
      assert.equal(state.data.topic, 'x');
      assert.equal(workflowStateOwnerId(state), OWNER);
    });
  });

  it('cancels an execution that has not ended and leaves an ended one alone', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const { events, deps } = recorders();
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: fn => (finish = fn)
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });

      const cancelled = await engine.cancelAnywhere(executionId, 'user_cancelled');
      assert.equal(cancelled.status, WorkflowStatus.CANCELLED);
      await finish();
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.CANCELLED);
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start', 'workflow.cancelled']
      );

      const again = await engine.cancel(executionId);
      assert.equal(again.status, WorkflowStatus.CANCELLED);
      await assert.rejects(engine.cancel('wf-exec-missing'), { code: 'EXECUTION_NOT_FOUND' });
      await assert.rejects(engine.resumeFromTerminated(executionId), { code: 'USER_CANCELLED' });
    });
  });

  it('does not write an execution back that was removed before it ended', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const { events, deps } = recorders();
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: fn => (finish = fn)
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      // A user deletion removes the stored state while the end is pending.
      await repository.remove(executionId);
      await finish();
      assert.equal(await repository.read(executionId), null);
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start']
      );
    });
  });

  it('keeps a cancel that arrives while the loop reads the storage', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const { events, deps } = recorders();
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: fn => (finish = fn)
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      // The loop reads the stored state, still running; a cancel lands before
      // the loop ends the execution.
      const read = repository.read.bind(repository);
      repository.read = async (id, options) => {
        const stored = await read(id, options);
        repository.read = read;
        await engine.cancel(executionId);
        return stored;
      };
      await finish();
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.CANCELLED);
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start', 'workflow.cancelled']
      );
    });
  });

  it('ends an execution once the storage can be read again', { timeout: 5000 }, async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const { events, deps } = recorders();
      let finish = null;
      let onDefer = () => {};
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: fn => {
          finish = fn;
          onDefer();
        },
        readRetryDelaysMs: [5]
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      const read = repository.documents.get.bind(repository.documents);
      let failures = 1;
      repository.documents.get = async (...args) => {
        if (failures-- > 0) throw new Error('storage unreachable');
        return read(...args);
      };
      const first = finish;
      // The loop runs again after its wait: it is deferred once more.
      const again = new Promise(resolve => (onDefer = resolve));
      await first();
      await again;
      assert.notEqual(finish, first, 'the loop is tried again');
      repository.documents.get = read;
      await finish();
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.COMPLETED);
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start', 'workflow.complete']
      );
    });
  });

  it('gives up on the loop after its last try and leaves the execution running', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: fn => (finish = fn),
        readRetryDelaysMs: []
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      const read = repository.documents.get.bind(repository.documents);
      repository.documents.get = async () => {
        throw new Error('storage unreachable');
      };
      await finish();
      repository.documents.get = read;
      assert.equal(engine.loops.has(executionId), false);
      assert.equal(engine.readRetries.has(executionId), false);
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.RUNNING);
    });
  });

  /** Make the stored write of the end `status` fail `times` times. */
  function failEndWrites(repository, status, times) {
    const write = repository.write.bind(repository);
    let left = times;
    repository.write = async (id, state, options) => {
      if (state?.status === status && left > 0) {
        left -= 1;
        throw new Error('storage unreachable');
      }
      return write(id, state, options);
    };
    return () => (repository.write = write);
  }

  /** Wait until `check` holds, or fail after `timeoutMs`. */
  async function waitFor(check, timeoutMs = 2000) {
    const until = Date.now() + timeoutMs;
    while (!(await check())) {
      if (Date.now() > until) throw new Error('timed out');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }

  it('stores the end of a run again once the storage takes it', { timeout: 5000 }, async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const { events, deps } = recorders();
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: fn => (finish = fn),
        endRetryDelaysMs: [5, 5]
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      failEndWrites(repository, WorkflowStatus.COMPLETED, 2);
      await finish();
      // Not stored: nothing is announced, the execution is still open.
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.RUNNING);
      assert.equal((await stateManager.get(executionId)).status, WorkflowStatus.RUNNING);
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start']
      );
      await waitFor(
        async () => (await repository.read(executionId))?.status === WorkflowStatus.COMPLETED
      );
      await waitFor(() => !engine.loops.has(executionId));
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start', 'workflow.complete']
      );
      assert.equal(engine.endRetries.has(executionId), false);
    });
  });

  it('gives up on an end after its last try and leaves the execution running', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const { events, deps } = recorders();
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...deps,
        defer: fn => (finish = fn),
        endRetryDelaysMs: []
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      failEndWrites(repository, WorkflowStatus.COMPLETED, 1);
      await finish();
      assert.equal(engine.loops.has(executionId), false);
      assert.equal(engine.endRetries.has(executionId), false);
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.RUNNING);
      assert.deepEqual(
        events.map(e => e.event),
        ['workflow.start']
      );
    });
  });

  it(
    'keeps a cancel that came while an end waited for its next try',
    { timeout: 5000 },
    async () => {
      await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
        const { events, deps } = recorders();
        let finish = null;
        const engine = new WorkflowEngineV2({
          stateManager,
          definitions,
          stepStates,
          ...deps,
          defer: fn => (finish = fn),
          endRetryDelaysMs: [30]
        });
        const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
        failEndWrites(repository, WorkflowStatus.COMPLETED, 1);
        await finish();
        await engine.cancel(executionId);
        await new Promise(resolve => setTimeout(resolve, 60));
        await waitFor(() => !engine.loops.has(executionId));
        assert.equal((await repository.read(executionId)).status, WorkflowStatus.CANCELLED);
        assert.deepEqual(
          events.map(e => e.event),
          ['workflow.start', 'workflow.cancelled']
        );
      });
    }
  );

  it('refuses to delete an execution it still has to end', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: fn => (finish = fn)
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      await assert.rejects(engine.deleteExecution(executionId), { code: 'EXECUTION_ACTIVE' });
      await finish();
      await engine.deleteExecution(executionId);
      assert.equal(await repository.read(executionId), null);
    });
  });

  it('reports a delete the storage refused and keeps the state', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      let finish = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: fn => (finish = fn)
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      await finish();
      const remove = repository.documents.delete.bind(repository.documents);
      repository.documents.delete = async () => {
        throw new Error('storage unreachable');
      };
      await assert.rejects(engine.deleteExecution(executionId), { code: 'STORAGE_ERROR' });
      repository.documents.delete = remove;
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.COMPLETED);
    });
  });
});

describe('executions of both engines coexist', () => {
  it('routes cancel to the engine that started each execution', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      const legacy = fakeEngine('legacy');
      legacy.getState = id => stateManager.get(id);
      const v2 = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: () => {}
      });
      const engines = { legacy, v2 };

      await repository.write('wf-exec-old', legacyState('wf-exec-old', WorkflowStatus.RUNNING), {
        ownerId: OWNER
      });
      const { executionId } = await startWorkflow(
        V2_WORKFLOW,
        {},
        { user: { id: OWNER } },
        engines
      );

      for (const id of ['wf-exec-old', executionId]) {
        await (await engineForExecution(id, engines)).cancelAnywhere(id, 'user_cancelled');
      }
      assert.deepEqual(legacy.calls, [
        { op: 'cancelAnywhere', id: 'wf-exec-old', reason: 'user_cancelled' }
      ]);
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.CANCELLED);
    });
  });

  it('retention removes old ended executions of both engines and keeps a paused one', async () => {
    await withStore(async ({ repository, runSummaries, stateManager, definitions, stepStates }) => {
      let ending = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: fn => (ending = fn())
      });
      const { executionId: newId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      await ending;
      await repository.write('wf-exec-old', legacyState('wf-exec-old', WorkflowStatus.COMPLETED), {
        ownerId: OWNER
      });
      await repository.write(
        'wf-exec-paused',
        legacyState('wf-exec-paused', WorkflowStatus.PAUSED),
        { ownerId: OWNER }
      );

      const quiet = { debug() {}, info() {}, warn() {}, error() {} };
      await sweepWorkflowStates({
        repository,
        runSummaries,
        retentionDays: 1,
        now: () => Date.now() + 2 * DAY_MS,
        logger: quiet,
        definitions
      });
      assert.equal(await repository.read(newId), null);
      await assert.rejects(definitions.get(newId), { code: 'WORKFLOW_DEFINITION_MISSING' });
      definitions.forget(newId);
      await assert.rejects(definitions.get(newId), { code: 'WORKFLOW_DEFINITION_MISSING' });
      assert.equal(await repository.read('wf-exec-old'), null);
      assert.notEqual(await repository.read('wf-exec-paused'), null);
    });
  });

  it('retention keeps an execution it could not clear, and clears it on the next sweep', async () => {
    await withStore(async ({ repository, runSummaries, stateManager, definitions, stepStates }) => {
      let ending = null;
      const engine = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: fn => (ending = fn())
      });
      const { executionId } = await engine.start(V2_WORKFLOW, {}, { user: { id: OWNER } });
      await ending;
      const quiet = { debug() {}, info() {}, warn() {}, error() {} };
      const sweep = () =>
        sweepWorkflowStates({
          repository,
          runSummaries,
          retentionDays: 1,
          now: () => Date.now() + 2 * DAY_MS,
          logger: quiet,
          definitions,
          stepStates
        });
      const remove = definitions.remove.bind(definitions);
      definitions.remove = async () => {
        throw new Error('storage unreachable');
      };
      await sweep();
      assert.notEqual(await repository.read(executionId), null, 'the state stays');
      definitions.remove = remove;
      await sweep();
      assert.equal(await repository.read(executionId), null);
      definitions.forget(executionId);
      await assert.rejects(definitions.get(executionId), { code: 'WORKFLOW_DEFINITION_MISSING' });
    });
  });

  it('the orphan sweep fails a stuck execution of either engine', async () => {
    await withStore(async ({ repository }) => {
      await repository.write('wf-exec-old', legacyState('wf-exec-old', WorkflowStatus.RUNNING), {
        ownerId: OWNER
      });
      await repository.write(
        'wf-exec-new',
        legacyState('wf-exec-new', WorkflowStatus.RUNNING, { engine: ENGINE_V2 }),
        { ownerId: OWNER }
      );
      await sweepOrphanedExecutions({
        requireSchedulerOwner: false,
        repository,
        heldByAnotherWorker: () => false
      });
      const old = await repository.read('wf-exec-old');
      const fresh = await repository.read('wf-exec-new');
      assert.equal(old.status, WorkflowStatus.FAILED);
      assert.equal(fresh.status, WorkflowStatus.FAILED);
      assert.equal(fresh.engine, ENGINE_V2, 'the sweep keeps the engine field');
    });
  });

  it('boot recovery resumes each interrupted execution on its own engine', async () => {
    await withStore(async ({ repository, stateManager, definitions, stepStates }) => {
      await repository.write('wf-exec-old', legacyState('wf-exec-old', WorkflowStatus.RUNNING), {
        ownerId: OWNER
      });
      await repository.write(
        'wf-exec-new',
        legacyState('wf-exec-new', WorkflowStatus.RUNNING, {
          workflowId: V2_WORKFLOW.id,
          engine: ENGINE_V2
        }),
        { ownerId: OWNER }
      );
      await definitions.create('wf-exec-new', V2_WORKFLOW, { ownerId: OWNER });
      await repository.write(
        'wf-exec-replaced',
        legacyState('wf-exec-replaced', WorkflowStatus.RUNNING, { workflowId: 'replaced' }),
        { ownerId: OWNER }
      );
      const resumedOnLegacy = [];
      const legacy = {
        getState: id => stateManager.get(id),
        resumeFromCheckpoint: async (_definition, id) => resumedOnLegacy.push(id)
      };
      const v2 = new WorkflowEngineV2({
        stateManager,
        definitions,
        stepStates,
        ...recorders().deps,
        defer: runNow
      });
      // As `startup/worker.js` wires it. The file of `replaced` became a
      // version 2 workflow while its legacy run was interrupted.
      const files = [LEGACY_WORKFLOW, { ...V2_WORKFLOW, id: 'replaced' }];
      let fileReads = 0;
      const { resolveDefinition, resumingEngine } = createBootResume({
        legacy,
        v2,
        loadWorkflows: async () => {
          fileReads += 1;
          return files;
        }
      });
      const result = await resumeInterruptedRuns({
        engine: resumingEngine,
        resolveDefinition,
        requireSchedulerOwner: false,
        repository,
        heldByAnotherWorker: () => false
      });
      assert.deepEqual([...result.resumed].sort(), ['wf-exec-new', 'wf-exec-old']);
      assert.deepEqual(result.skipped, ['wf-exec-replaced'], 'a replaced file is not resumed');
      assert.deepEqual(resumedOnLegacy, ['wf-exec-old']);
      await v2.settled('wf-exec-new');
      assert.equal((await repository.read('wf-exec-new')).status, WorkflowStatus.COMPLETED);
      assert.equal(fileReads, 2, 'only the legacy runs read the file');
      const marker = await resolveDefinition(await stateManager.get('wf-exec-new'));
      assert.deepEqual(marker.definition, { id: V2_WORKFLOW.id, schemaVersion: 2 });
    });
  });
});

describe('one start function', () => {
  /** Source files under server/ that hold code (tests and dependencies excluded). */
  function serverSources() {
    const root = path.join(REPO_ROOT, 'server');
    const skip = new Set(['node_modules', 'tests', 'public', 'defaults', 'migrations']);
    const files = [];
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) files.push(full);
      }
    };
    walk(root);
    return files;
  }

  it('a definition from a request never reaches the legacy engine', async () => {
    const started = [];
    const engines = {
      legacy: { start: async () => started.push('legacy') },
      v2: { start: async () => started.push('v2') }
    };
    await assert.rejects(startUnsavedWorkflow(LEGACY_WORKFLOW, {}, {}, engines), {
      code: 'WORKFLOW_FORMAT_UNSUPPORTED'
    });
    await startUnsavedWorkflow(V2_WORKFLOW, {}, {}, engines);
    assert.deepEqual(started, ['v2']);
  });

  it('no code outside startWorkflow.js calls engine.start(', () => {
    const allowed = new Set(['server/services/workflow/startWorkflow.js']);
    const offenders = [];
    for (const file of serverSources()) {
      const relative = path.relative(REPO_ROOT, file).split(path.sep).join('/');
      if (allowed.has(relative)) continue;
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        const code = line.trim();
        // Doc comments show usage; they are not calls.
        if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) return;
        if (/[Ee]ngine(V2)?(\(\))?\s*\.start\(/.test(code)) {
          offenders.push(`${relative}:${index + 1}`);
        }
      });
    }
    assert.deepEqual(offenders, [], 'Start a workflow through startWorkflow() (startWorkflow.js)');
  });
});
