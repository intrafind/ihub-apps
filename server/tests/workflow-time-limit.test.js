// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The time limit of a workflow (`config.maxExecutionTime`): a run that works
 * longer fails and says so; the time it waits for a person does not count, the
 * work before the wait does; a restart by a person gives it its whole time again.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { failureCategoryOf } from '../services/run/failureCategory.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import { startWorkClock } from '../services/workflow/v2/workClock.js';
import { up, version } from '../migrations/V302__workflow_time_limit_only_when_chosen.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';

const USER = { id: 'ada', name: 'Ada' };
const LIMIT_MS = 1000;
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** A step that works until its signal stops it, or for `ms`. */
const working =
  ms =>
  ({ signal }) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ output: { text: 'done' } }), ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });

async function withEngine(executors, fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-limit-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const repository = new WorkflowStateRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet
  });
  const engine = new WorkflowEngineV2({
    stateManager: new StateManager({ repository }),
    definitions: new DefinitionStore({ documents: () => provider.documents }),
    stepStates: new StepStateStore({ documents: () => provider.documents }),
    jobs: async () => null,
    events: { emit: () => {} },
    ledger: { startRun: async () => {}, endRun: () => {}, append: () => {} },
    registry: () => ({ updateStatus: () => {} }),
    controller: async () => ({ startControllerRun }),
    executorFor: kind => executors[kind] ?? executorFor(kind),
    evidence: async () => {}
  });
  try {
    await fn(engine, repository);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

const workflow = (steps, config = { maxExecutionTime: LIMIT_MS }) => ({
  id: 'limited',
  name: { en: 'Limited' },
  schemaVersion: 2,
  config,
  steps: [{ id: 'start', kind: 'start' }, ...steps],
  results: {}
});

describe('the time limit of a run', () => {
  it('stops a run that works longer, and a restart gives it its whole time again', async () => {
    let calls = 0;
    const slowOnce = params => working((calls += 1) === 1 ? 10_000 : 10)(params);
    await withEngine({ 'write-result': slowOnce }, async (engine, repository) => {
      const { executionId } = await engine.start(
        workflow([{ id: 'slow', kind: 'write-result', name: 'a', template: 'a' }]),
        {},
        { user: USER }
      );
      await engine.settled(executionId);
      const failed = await repository.read(executionId);
      assert.equal(failed.status, WorkflowStatus.FAILED);
      assert.equal(failed.errors.at(-1).code, 'WORKFLOW_TIME_LIMIT');
      assert.match(failed.errors.at(-1).message, /time limit of 1 seconds/);
      assert.equal(failed.steps.slow.status, 'failed');
      assert.deepEqual(failed.failedNodes, ['slow']);
      assert.ok(failed.activeMs >= LIMIT_MS - 50);

      await engine.resumeFromTerminated(executionId, { user: USER });
      await engine.settled(executionId);
      const done = await repository.read(executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.ok(done.activeMs < LIMIT_MS);
    });
  });

  it('leaves an action it cut off to the owner, at the top and in a For each', async () => {
    const mail = { id: 'mail', kind: 'action', action: 'mail:send', with: {} };
    for (const [steps, key] of [
      [[mail], 'mail'],
      [
        [
          { id: 'each', kind: 'for-each', items: 'input.names' },
          { ...mail, parent: 'each' }
        ],
        'each'
      ]
    ]) {
      await withEngine({ action: working(10_000) }, async (engine, repository) => {
        const definition = workflow(steps);
        definition.steps[0].inputs = { names: { type: 'lines' } };
        const { executionId } = await engine.start(
          definition,
          { names: ['a', 'b'] },
          { user: USER }
        );
        await engine.settled(executionId);
        const end = await repository.read(executionId);
        assert.equal(end.status, WorkflowStatus.FAILED);
        assert.equal(end.attention?.code, 'UNKNOWN_OUTCOME', JSON.stringify(end.errors));
        const entry = end.steps[key];
        const last = key === 'mail' ? entry : entry.items['0'].steps.mail;
        assert.equal(last.status, 'unknown');
      });
    }
  });

  it('does not count the time a run waits for a person, but the work before it', async () => {
    const executors = {
      'write-result': working(600),
      'ask-person': async () => ({ wait: { question: 'Go on?' } })
    };
    const steps = [
      { id: 'one', kind: 'write-result', name: 'a', template: 'a' },
      { id: 'ask', kind: 'ask-person', question: 'Go on?', after: ['one'] },
      { id: 'two', kind: 'write-result', name: 'b', template: 'b', after: ['ask'] }
    ];
    await withEngine(executors, async (engine, repository) => {
      const { executionId } = await engine.start(workflow(steps), {}, { user: USER });
      await engine.settled(executionId);
      await sleep(LIMIT_MS + 100);
      const waiting = await repository.read(executionId);
      assert.equal(waiting.status, WorkflowStatus.PAUSED);
      assert.ok(waiting.activeMs < LIMIT_MS);
      await engine.resume(executionId, { stepId: 'ask', answer: 'yes' });
      await engine.settled(executionId);
      // 600 ms before the question and 600 ms after it: over the limit.
      const end = await repository.read(executionId);
      assert.equal(end.status, WorkflowStatus.FAILED);
      assert.equal(end.errors.at(-1).code, 'WORKFLOW_TIME_LIMIT');
      assert.equal(end.steps.one.status, 'completed');
    });
  });

  it('has no limit without a value, and its failure is one of a limit', () => {
    assert.equal(startWorkClock({}).signal, null);
    assert.equal(failureCategoryOf('WORKFLOW_TIME_LIMIT'), 'limit');
    const parsed = workflowConfigSchema.parse({
      ...workflow([{ id: 'a', kind: 'write-result', name: 'a', template: 'a' }], {}),
      version: '1.0.0',
      description: { en: 'd' }
    });
    assert.equal(parsed.config.maxExecutionTime, undefined);
  });
});

describe('migration V302', () => {
  it('removes only the 5 minutes a save wrote by itself', async () => {
    assert.equal(version, '302');
    const files = {
      'workflows/a.json': { id: 'a', config: { maxExecutionTime: 300000, maxNodes: 20 } },
      'workflows/b.json': { id: 'b', config: { maxExecutionTime: 1800000 } },
      'workflows/c.json': { id: 'c' }
    };
    const written = [];
    const ctx = {
      listFiles: async () => ['a.json', 'b.json', 'c.json', 'broken.json'],
      readJson: async file => {
        if (!files[file]) throw new Error('not JSON');
        return structuredClone(files[file]);
      },
      writeJson: async (file, data) => {
        written.push(file);
        files[file] = data;
      },
      removeKey: (object, key) => {
        assert.equal(key, 'config.maxExecutionTime');
        delete object.config.maxExecutionTime;
      },
      log() {},
      warn() {}
    };
    await up(ctx);
    await up(ctx);
    assert.deepEqual(written, ['workflows/a.json']);
    assert.deepEqual(files['workflows/a.json'].config, { maxNodes: 20 });
    assert.equal(files['workflows/b.json'].config.maxExecutionTime, 1800000);
  });
});
