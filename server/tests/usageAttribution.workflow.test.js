// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A workflow carries the usage origin of the turn that started it (#3781).
 *
 * A chat turn and a scheduled run run inside a usage attribution scope
 * (`withUsageAttribution`, AsyncLocalStorage). `WorkflowEngine.start` starts
 * the execution loop without awaiting it, but inside that scope, so every
 * node of the workflow, and every model call a node makes, is attributed to
 * the turn: `interactive`, or `scheduled` with its task and trigger, also
 * after the turn's scope has ended. A workflow started outside every scope
 * (on its own) carries no origin. `docs/usage-reporting.md` says the same.
 *
 * Run: node --test server/tests/usageAttribution.workflow.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { WorkflowEngine } from '../services/workflow/WorkflowEngine.js';
import {
  currentUsageAttribution,
  withUsageAttribution
} from '../services/usage/usageAttribution.js';
import { startTestStorage, stateManagerFor } from './helpers/testStorage.js';

/** A node that notes the attribution its work runs under, then ends the workflow. */
function probe() {
  let resolveSeen;
  const seen = new Promise(resolve => {
    resolveSeen = resolve;
  });
  return {
    seen,
    executor: {
      async execute() {
        // A model call of a node is a step later: the scope must survive awaits.
        await new Promise(resolve => setImmediate(resolve));
        resolveSeen({ ...currentUsageAttribution() });
        return { status: 'completed', output: 'ok', isTerminal: true };
      }
    }
  };
}

/** Wait until an execution has ended, so its last writes land before the storage stops. */
async function ended(engine, state) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const current = await engine.getState(state.executionId);
    if (['completed', 'failed', 'cancelled'].includes(current?.status)) return current.status;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return 'running';
}

const workflowOf = id => ({
  id,
  nodes: [{ id: 'n1', type: 'usage-probe' }],
  edges: [],
  config: {}
});

describe('the usage origin of a workflow', () => {
  let storage;
  let engine;

  before(async () => {
    storage = await startTestStorage({ prefix: 'ihub-usage-workflow-' });
    engine = new WorkflowEngine({ stateManager: stateManagerFor(storage) });
  });

  after(async () => {
    await storage?.stop();
  });

  it('is the origin of the scheduled run that started it, with its task and trigger', async () => {
    const { seen, executor } = probe();
    engine.registerExecutor('usage-probe', executor);
    const state = await withUsageAttribution(
      { origin: 'scheduled', taskId: 'st-7', trigger: 'manual' },
      () => engine.start(workflowOf('wf-usage-scheduled'), {}, { user: { id: 'u1' } })
    );
    // The turn's scope has ended here; the execution loop keeps it.
    assert.deepEqual(currentUsageAttribution(), {});
    assert.deepEqual(await seen, { origin: 'scheduled', taskId: 'st-7', trigger: 'manual' });
    assert.equal(await ended(engine, state), 'completed');
  });

  it('is interactive when a chat turn started it', async () => {
    const { seen, executor } = probe();
    engine.registerExecutor('usage-probe', executor);
    const state = await withUsageAttribution({ origin: 'interactive' }, () =>
      engine.start(workflowOf('wf-usage-chat'), {}, { user: { id: 'u1' } })
    );
    assert.deepEqual(await seen, { origin: 'interactive' });
    assert.equal(await ended(engine, state), 'completed');
  });

  it('is none when the workflow was started on its own', async () => {
    const { seen, executor } = probe();
    engine.registerExecutor('usage-probe', executor);
    const state = await engine.start(workflowOf('wf-usage-alone'), {}, { user: { id: 'u1' } });
    assert.deepEqual(await seen, {});
    assert.equal(await ended(engine, state), 'completed');
  });
});
