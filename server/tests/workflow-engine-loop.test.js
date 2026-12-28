// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The loop of the new workflow engine and the definition per run (#3788 PRs
 * 1 and 2):
 *
 * - a two-step version 2 workflow (Start, Write result) runs end to end;
 * - every execution stores the definition it starts with, and runs on that
 *   copy only: after an admin edits the workflow, while it waits, and after a
 *   restart of the server, it finishes on the original, and its evidence
 *   names the original's hash;
 * - every execution is one run on the ledger from its first event;
 * - a step that cannot run, a missing input and a missing definition fail
 *   the run with a code; a failed run starts again from the failed step;
 * - a cancel while a step runs wins, and the step's output is not kept;
 * - no code of the new engine reads `_workflowDefinition`.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import {
  DefinitionStore,
  MAX_DEFINITION_BYTES,
  definitionOf,
  hashOf
} from '../services/workflow/v2/DefinitionStore.js';
import {
  StepStateStore,
  WORKFLOW_STEP_STATES_NAMESPACE
} from '../services/workflow/v2/stepState.js';
import { epochKey } from '../services/run/jobs/lease.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import { planOf } from '../services/workflow/v2/plan.js';
import { countModelCall, countToolCall } from '../services/usage/workUsage.js';
import { buildEvidence } from '../services/chat/evidenceRecord.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OWNER = 'ada';
const USER = { id: OWNER, name: 'Ada' };

/** Start, then a report from the input. */
const TWO_STEPS = Object.freeze({
  id: 'brief',
  name: { en: 'Brief' },
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
    {
      id: 'report',
      kind: 'write-result',
      name: 'brief.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    }
  ],
  results: { report: 'steps.report.output.artifact' }
});

/** Start, a question to a person, then a report from the input and the answer. */
const ASKING = Object.freeze({
  id: 'asking',
  name: { en: 'Asking' },
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
    { id: 'ask', kind: 'ask-person', question: { en: 'Go on?' } },
    {
      id: 'report',
      kind: 'write-result',
      name: 'r.md',
      template: 'original {{topic}} {{answer}}',
      variables: { topic: 'input.topic', answer: 'steps.ask.output.answer' }
    }
  ],
  results: { text: 'steps.report.output.artifact.text' }
});

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Storage over a scratch directory; removed after `fn`. */
async function withStorage(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-loop-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    await fn(provider);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/**
 * An engine over the storage, as one server process builds it. A second
 * call over the same storage is the process after a restart: nothing in
 * memory is shared.
 */
function processOver(provider, { executors = {}, jobs = async () => null, ledgerOf } = {}) {
  const events = [];
  const ledger = [];
  const evidence = [];
  const repository = new WorkflowStateRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet
  });
  const stateManager = new StateManager({ repository });
  const definitions = new DefinitionStore({ documents: () => provider.documents });
  const stepStates = new StepStateStore({ documents: () => provider.documents });
  const engine = new WorkflowEngineV2({
    stateManager,
    definitions,
    stepStates,
    jobs,
    events: { emit: (_channel, payload) => events.push(payload) },
    ledger: ledgerOf?.(ledger) ?? {
      startRun: async run => ledger.push({ op: 'start', run }),
      endRun: (runId, end) => ledger.push({ op: 'end', runId, end }),
      append: (runId, type) => ledger.push({ op: 'append', runId, type })
    },
    registry: () => ({ updateStatus: () => {} }),
    controller: async () => ({ startControllerRun }),
    executorFor: kind => (Object.hasOwn(executors, kind) ? executors[kind] : executorFor(kind)),
    evidence: async params => evidence.push(params)
  });
  return { engine, events, ledger, evidence, repository, definitions, stepStates, stateManager };
}

/** An Ask a person stand-in: it waits for an answer. */
const waitForAnswer = async ({ step }) => ({ wait: { question: step.question } });

describe('the new engine runs a version 2 workflow', () => {
  it('runs Start and Write result end to end', async () => {
    await withStorage(async provider => {
      const { engine, events, ledger, evidence, repository } = processOver(provider);
      const started = await engine.start(TWO_STEPS, { topic: 'Rivers' }, { user: USER });
      assert.equal(started.status, WorkflowStatus.RUNNING);
      assert.deepEqual(started.steps, {
        start: { status: 'pending' },
        report: { status: 'pending' }
      });
      assert.equal(started.definitionHash, hashOf(definitionOf(TWO_STEPS)));

      await engine.settled(started.executionId);
      const stored = await repository.read(started.executionId);
      assert.equal(stored.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(stored.steps.start.output, { topic: 'Rivers' });
      assert.deepEqual(stored.steps.report.output.artifact, {
        name: 'brief.md',
        text: '# Rivers',
        bytes: 8
      });
      assert.deepEqual(stored.results.report.text, '# Rivers');
      assert.deepEqual(stored.completedNodes, ['start', 'report']);

      assert.deepEqual(
        events.map(event => [event.event, event.nodeId ?? null]),
        [
          ['workflow.start', null],
          ['workflow.node.start', 'start'],
          ['workflow.node.complete', 'start'],
          ['workflow.node.start', 'report'],
          ['workflow.node.complete', 'report'],
          ['workflow.complete', null]
        ]
      );
      assert.equal(events[1].title, 'Start');
      assert.equal(events[3].title, 'Write result');

      // One run on the ledger from the first event: the controlling run.
      assert.equal(ledger[0].op, 'start');
      assert.equal(ledger[0].run.runId, started.executionId);
      assert.equal(ledger[0].run.refs.engine, 'v2');
      assert.equal(ledger[0].run.refs.definitionHash, started.definitionHash);
      assert.deepEqual(ledger.at(-1), {
        op: 'end',
        runId: started.executionId,
        end: { status: 'completed', finishReason: null }
      });

      assert.equal(evidence.length, 1);
      assert.deepEqual(evidence[0].summary.workflow, {
        id: 'brief',
        definition: started.definitionHash,
        revision: 1
      });
      assert.equal(evidence[0].user.id, OWNER);
    });
  });

  it('finishes on the definition it started with after an edit, a pause and a restart', async () => {
    await withStorage(async provider => {
      const first = processOver(provider, { executors: { 'ask-person': waitForAnswer } });
      const workflow = structuredClone(ASKING);
      const started = await first.engine.start(workflow, { topic: 'tea' }, { user: USER });
      await first.engine.settled(started.executionId);

      const paused = await first.repository.read(started.executionId);
      assert.equal(paused.status, WorkflowStatus.PAUSED);
      assert.equal(paused.steps.ask.status, 'waiting');
      assert.deepEqual(paused.steps.ask.wait, { question: { en: 'Go on?' } });
      assert.ok(first.ledger.some(entry => entry.type === 'run/paused'));

      // An admin edits the workflow while the run waits.
      workflow.steps[2].template = 'edited {{topic}}';
      workflow.steps.push({ id: 'extra', kind: 'write-result', name: 'x', template: 'x' });

      // The server restarts: a new process over the same storage.
      const second = processOver(provider, { executors: { 'ask-person': waitForAnswer } });
      const recovered = await second.engine.resumeFromCheckpoint(null, started.executionId);
      assert.equal(recovered.status, WorkflowStatus.PAUSED, 'a waiting run keeps waiting');

      await second.engine.resume(started.executionId, { stepId: 'ask', answer: 'yes' });
      await second.engine.settled(started.executionId);

      const done = await second.repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.equal(done.results.text, 'original tea yes');
      assert.equal('extra' in done.steps, false);
      assert.equal(done.definitionHash, hashOf(definitionOf(ASKING)));
      assert.deepEqual(second.evidence[0].summary.workflow, {
        id: 'asking',
        definition: hashOf(definitionOf(ASKING)),
        revision: 1
      });
      assert.ok(second.ledger.some(entry => entry.type === 'run/resumed'));
    });
  });

  it('continues a running execution after a restart, on the stored definition', async () => {
    await withStorage(async provider => {
      const first = processOver(provider);
      first.engine.defer = () => {}; // the process stops before the loop ran
      const started = await first.engine.start(TWO_STEPS, { topic: 'Salt' }, { user: USER });

      const second = processOver(provider);
      await second.engine.resumeFromCheckpoint(null, started.executionId);
      await second.engine.settled(started.executionId);
      const done = await second.repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.equal(done.results.report.text, '# Salt');
    });
  });

  it('fails a step whose kind cannot run yet, and a missing required input', async () => {
    await withStorage(async provider => {
      // Every kind runs now: a kind without an executor stands in for one that does not.
      const { engine, events, ledger, repository } = processOver(provider, {
        executors: { action: null }
      });
      const extracting = {
        ...TWO_STEPS,
        id: 'x',
        steps: [TWO_STEPS.steps[0], { id: 'facts', kind: 'action', action: 'memory.read-section' }],
        results: {}
      };
      const one = await engine.start(extracting, { topic: 'a' }, { user: USER });
      await engine.settled(one.executionId);
      const failed = await repository.read(one.executionId);
      assert.equal(failed.status, WorkflowStatus.FAILED);
      assert.equal(failed.steps.facts.status, 'failed');
      assert.equal(failed.steps.facts.error.code, 'STEP_NOT_AVAILABLE');
      assert.deepEqual(failed.failedNodes, ['facts']);
      const failure = events.find(event => event.event === 'workflow.failed');
      assert.equal(failure.error.code, 'STEP_NOT_AVAILABLE');
      assert.match(failure.error.message, /^Step "Action" failed: /);
      assert.equal(ledger.at(-1).end.status, 'error');

      const two = await engine.start(TWO_STEPS, {}, { user: USER });
      await engine.settled(two.executionId);
      const missing = await repository.read(two.executionId);
      assert.equal(missing.status, WorkflowStatus.FAILED);
      assert.equal(missing.steps.start.error.code, 'STEP_INPUT_MISSING');
    });
  });

  it('fails a run whose definition is gone, and does not run any step', async () => {
    await withStorage(async provider => {
      const { engine, repository, definitions } = processOver(provider);
      engine.defer = () => {};
      const started = await engine.start(TWO_STEPS, { topic: 'a' }, { user: USER });
      await definitions.remove(started.executionId);

      const after = processOver(provider);
      await after.engine.resumeFromCheckpoint(null, started.executionId);
      await after.engine.settled(started.executionId);
      const failed = await repository.read(started.executionId);
      assert.equal(failed.status, WorkflowStatus.FAILED);
      assert.equal(failed.errors.at(-1).code, 'WORKFLOW_DEFINITION_MISSING');
      assert.equal(failed.steps.start.status, 'pending');
      await assert.rejects(after.engine.resumeFromTerminated(started.executionId), {
        code: 'WORKFLOW_DEFINITION_MISSING'
      });
    });
  });

  it('starts a failed run again from the step that failed; finished steps keep their output', async () => {
    await withStorage(async provider => {
      let calls = 0;
      const flaky = async params => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('disk full'), { code: 'WRITE_FAILED' });
        return executorFor('write-result')(params);
      };
      const { engine, repository, events } = processOver(provider, {
        executors: { 'write-result': flaky }
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Ink' }, { user: USER });
      await engine.settled(started.executionId);
      assert.equal((await repository.read(started.executionId)).status, WorkflowStatus.FAILED);

      await engine.resumeFromTerminated(started.executionId);
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.equal(done.results.report.text, '# Ink');
      assert.equal(calls, 2);
      assert.equal(
        events.filter(event => event.event === 'workflow.node.start' && event.nodeId === 'start')
          .length,
        1,
        'the finished Start step does not run again'
      );
      await assert.rejects(engine.resumeFromTerminated(started.executionId), {
        code: 'INVALID_STATE_FOR_RESUME'
      });
    });
  });

  it('a run that could not become a job still acts for the person who started it', async () => {
    await withStorage(async provider => {
      const seen = [];
      const writer = async params => {
        seen.push(params.user?.id ?? null);
        return executorFor('write-result')(params);
      };
      const refusing = {
        submit: async () => {
          throw Object.assign(new Error('the executor is down'), { code: 'EXECUTOR_DOWN' });
        }
      };
      const { engine, repository } = processOver(provider, {
        executors: { 'write-result': writer },
        jobs: async () => refusing
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Ink' }, { user: USER });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.equal(done.job, false, 'it ran in this process');
      assert.deepEqual(seen, ['ada']);
    });
  });

  it('a step acts for the person who started the run, and reports its activity', async () => {
    await withStorage(async provider => {
      const seen = [];
      let calls = 0;
      const writer = async params => {
        calls += 1;
        seen.push(params.user?.id ?? null);
        params.activity({ message: '3 searches, 12 documents' });
        if (calls === 1) throw Object.assign(new Error('disk full'), { code: 'WRITE_FAILED' });
        return executorFor('write-result')(params);
      };
      const { engine, events } = processOver(provider, {
        executors: { 'write-result': writer }
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Ink' }, { user: USER });
      await engine.settled(started.executionId);
      assert.deepEqual(seen, ['ada']);
      assert.equal(engine.principals.has(started.executionId), false, 'released at the end');
      const note = events.find(event => event.event === 'workflow.node.progress');
      assert.deepEqual(
        {
          nodeId: note.nodeId,
          stepType: note.stepType,
          title: note.title,
          message: note.message
        },
        {
          nodeId: 'report',
          stepType: 'write-result',
          title: 'Write result',
          message: '3 searches, 12 documents'
        }
      );
      assert.equal(events.find(event => event.event === 'workflow.node.start').stepType, 'start');

      // An admin who restarts someone else's run does not lend it their rights.
      await engine.resumeFromTerminated(started.executionId, {
        user: { id: 'root', groups: ['admins'] }
      });
      await engine.settled(started.executionId);
      assert.deepEqual(seen, ['ada', null]);
    });
  });

  it('a restart by the person who started the run acts for them again', async () => {
    await withStorage(async provider => {
      const seen = [];
      const failing = async params => {
        seen.push(params.user?.id ?? null);
        throw Object.assign(new Error('disk full'), { code: 'WRITE_FAILED' });
      };
      const { engine } = processOver(provider, { executors: { 'write-result': failing } });
      const started = await engine.start(TWO_STEPS, { topic: 'Ink' }, { user: USER });
      await engine.settled(started.executionId);
      await engine.resumeFromTerminated(started.executionId, { user: USER });
      await engine.settled(started.executionId);
      assert.deepEqual(seen, ['ada', 'ada']);
    });
  });

  it('hands the answer and every named result to the caller at the end', async () => {
    await withStorage(async provider => {
      const { engine, events } = processOver(provider);
      const started = await engine.start(
        { ...TWO_STEPS, results: { report: 'steps.report.output.artifact', topic: 'input.topic' } },
        { topic: 'Rivers' },
        { user: USER }
      );
      await engine.settled(started.executionId);
      const done = events.find(event => event.event === 'workflow.complete');
      assert.deepEqual(done.output.results.topic, 'Rivers');
      assert.equal(done.output.results.report.text, '# Rivers');
      assert.deepEqual(done.output.output, done.output.results);
    });
  });

  it('a cancel while a step runs wins: the output is not kept and nothing runs after', async () => {
    await withStorage(async provider => {
      let release;
      const gate = new Promise(resolve => (release = resolve));
      const slow = async params => {
        await gate;
        return executorFor('write-result')(params);
      };
      const { engine, repository, events } = processOver(provider, {
        executors: { 'write-result': slow }
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Ice' }, { user: USER });
      while (!events.some(event => event.nodeId === 'report')) {
        await new Promise(resolve => setImmediate(resolve));
      }
      await engine.cancel(started.executionId, 'user_cancelled');
      release();
      await engine.settled(started.executionId);
      const stopped = await repository.read(started.executionId);
      assert.equal(stopped.status, WorkflowStatus.CANCELLED);
      assert.equal(stopped.steps.report.output, undefined);
      assert.equal(events.at(-1).event, 'workflow.cancelled');
      await assert.rejects(engine.resumeFromTerminated(started.executionId), {
        code: 'USER_CANCELLED'
      });
    });
  });

  it('writes an input that holds {{…}} as it is: the value is not rendered again', async () => {
    await withStorage(async provider => {
      const { engine, repository } = processOver(provider);
      const started = await engine.start(
        TWO_STEPS,
        { topic: '{{topic}} and {{secret}}' },
        { user: USER }
      );
      await engine.settled(started.executionId);
      const stored = await repository.read(started.executionId);
      assert.equal(stored.status, WorkflowStatus.COMPLETED);
      assert.equal(stored.steps.report.output.artifact.text, '# {{topic}} and {{secret}}');
    });
  });

  it('keeps a definition in memory only while its run goes on', async () => {
    await withStorage(async provider => {
      const { engine, definitions } = processOver(provider);
      const done = await engine.start(TWO_STEPS, { topic: 'a' }, { user: USER });
      await engine.settled(done.executionId);
      assert.equal(definitions._cache.has(done.executionId), false);

      const failing = processOver(provider, {
        executors: {
          'write-result': async () => {
            throw Object.assign(new Error('no'), { code: 'STEP_FAILED' });
          }
        }
      });
      const failed = await failing.engine.start(TWO_STEPS, { topic: 'b' }, { user: USER });
      await failing.engine.settled(failed.executionId);
      assert.equal(failing.definitions._cache.has(failed.executionId), false);

      const waiting = processOver(provider, { executors: { 'ask-person': waitForAnswer } });
      const paused = await waiting.engine.start(ASKING, { topic: 'c' }, { user: USER });
      await waiting.engine.settled(paused.executionId);
      assert.equal(waiting.definitions._cache.has(paused.executionId), true);
      await waiting.engine.cancel(paused.executionId);
      assert.equal(waiting.definitions._cache.has(paused.executionId), false);

      // A read for a page does not fill the cache.
      const record = await definitions.get(paused.executionId, { cache: false });
      assert.equal(record.executionId, paused.executionId);
      assert.equal(definitions._cache.has(paused.executionId), false);
    });
  });

  it('deletes an ended execution together with its definition', async () => {
    await withStorage(async provider => {
      const { engine, repository, definitions } = processOver(provider);
      const started = await engine.start(TWO_STEPS, { topic: 'a' }, { user: USER });
      await engine.settled(started.executionId);
      await engine.deleteExecution(started.executionId);
      assert.equal(await repository.read(started.executionId), null);
      await assert.rejects(definitions.get(started.executionId), {
        code: 'WORKFLOW_DEFINITION_MISSING'
      });
    });
  });
});

/** Wait until the engine announced that `stepId` started. */
async function untilStepStarted(events, stepId) {
  while (!events.some(event => event.nodeId === stepId)) {
    await new Promise(resolve => setImmediate(resolve));
  }
}

/** A Write result that waits for `gate` before it writes. */
function gatedWriter(gate) {
  return async params => {
    await gate;
    return executorFor('write-result')(params);
  };
}

describe('the end of a run counts only once it is stored', () => {
  it('a cancel whose write fails leaves the run open, and a second cancel stores it', async () => {
    await withStorage(async provider => {
      let release;
      const gate = new Promise(resolve => (release = resolve));
      const { engine, repository, events } = processOver(provider, {
        executors: { 'write-result': gatedWriter(gate) }
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Ice' }, { user: USER });
      const id = started.executionId;
      await untilStepStarted(events, 'report');

      const write = repository.write.bind(repository);
      let failures = 1;
      repository.write = async (executionId, state, opts) => {
        if (state.status === WorkflowStatus.CANCELLED && failures-- > 0) {
          throw new Error('storage unavailable');
        }
        return write(executionId, state, opts);
      };
      await assert.rejects(engine.cancel(id, 'user_cancelled'), /storage unavailable/);
      assert.equal((await engine.getState(id)).status, WorkflowStatus.RUNNING);
      assert.equal((await repository.read(id)).status, WorkflowStatus.RUNNING);
      assert.ok(!events.some(event => event.event === 'workflow.cancelled'));

      const cancelled = await engine.cancel(id, 'user_cancelled');
      assert.equal(cancelled.status, WorkflowStatus.CANCELLED);
      release();
      await engine.settled(id);
      assert.equal((await repository.read(id)).status, WorkflowStatus.CANCELLED);
      assert.equal(events.filter(event => event.event === 'workflow.cancelled').length, 1);
    });
  });

  it('a run whose stored state was deleted meanwhile does not write it back', async () => {
    await withStorage(async provider => {
      let release;
      const gate = new Promise(resolve => (release = resolve));
      const { engine, repository, events } = processOver(provider, {
        executors: { 'write-result': gatedWriter(gate) }
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Gone' }, { user: USER });
      const id = started.executionId;
      await untilStepStarted(events, 'report');
      // The user deletion removed the state while this worker ran the step.
      await repository.remove(id);
      release();
      await engine.settled(id);
      assert.equal(await repository.read(id), null);
      assert.ok(!events.some(event => event.event === 'workflow.complete'));
    });
  });

  it('a user deletion between the check and the write of a step is not undone', async () => {
    await withStorage(async provider => {
      let release;
      const gate = new Promise(resolve => (release = resolve));
      const { engine, repository, stepStates, events } = processOver(provider, {
        executors: { 'write-result': gatedWriter(gate) }
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Late' }, { user: USER });
      const id = started.executionId;
      await untilStepStarted(events, 'report');
      const { epoch } = await stepStates.latest(id);

      // The read that checks the stored state still finds the run open. Right
      // after it, the user deletion cancels the run and removes what it
      // stored, before the step's save gets to write.
      const read = repository.read.bind(repository);
      let deleted = null;
      repository.read = async (executionId, options) => {
        const stored = await read(executionId, options);
        if (executionId === id && options?.strict && !deleted) {
          deleted = (async () => {
            await engine.cancel(id, 'user_deleted');
            await repository.remove(id);
            await provider.documents.delete(WORKFLOW_STEP_STATES_NAMESPACE, epochKey(id, epoch));
          })();
          await deleted;
        }
        return stored;
      };
      release();
      await engine.settled(id);
      await deleted;

      assert.equal(await repository.read(id), null);
      assert.equal(await stepStates.latest(id), null, 'no step state written back');
      assert.ok(!events.some(event => event.event === 'workflow.complete'));
    });
  });

  it('a cancel waits for an end that is still being stored', async () => {
    await withStorage(async provider => {
      const { engine, repository, stateManager } = processOver(provider);
      const started = await engine.start(TWO_STEPS, { topic: 'Slow' }, { user: USER });
      const id = started.executionId;
      // The run's end is on its way to storage when the cancel comes.
      const write = repository.write.bind(repository);
      let landed = false;
      let releaseWrite;
      const held = new Promise(resolve => (releaseWrite = resolve));
      repository.write = async (executionId, state, options) => {
        if (executionId === id && state.status === WorkflowStatus.COMPLETED) {
          await held;
          await write(executionId, state, options);
          landed = true;
          return;
        }
        return write(executionId, state, options);
      };
      while (stateManager.activeStates.get(id)?.status !== WorkflowStatus.COMPLETED) {
        await new Promise(resolve => setImmediate(resolve));
      }
      const cancelling = engine.cancel(id, 'user_deleted');
      setImmediate(releaseWrite);
      const state = await cancelling;
      assert.equal(state.status, WorkflowStatus.COMPLETED);
      assert.ok(landed, 'the cancel returned only after the end was stored');
      await engine.settled(id);
    });
  });

  it('a cancel on a worker that does not own the run hands its end to the owner', async () => {
    await withStorage(async provider => {
      let release;
      const gate = new Promise(resolve => (release = resolve));
      const recovered = [];
      const { engine, events, ledger } = processOver(provider, {
        executors: { 'write-result': gatedWriter(gate) },
        ledgerOf: ledger => ({
          isEnabled: () => true,
          ownsRun: () => false,
          startRun: async run => ledger.push({ op: 'start', run }),
          endRun: (runId, end) => ledger.push({ op: 'end', runId, end }),
          append: (runId, type) => ledger.push({ op: 'append', runId, type }),
          appendRecovered: async (runId, type, data) => recovered.push({ runId, type, data })
        })
      });
      const started = await engine.start(TWO_STEPS, { topic: 'Far' }, { user: USER });
      const id = started.executionId;
      await untilStepStarted(events, 'report');
      await engine.cancel(id, 'user_cancelled');
      release();
      await engine.settled(id);
      assert.ok(!ledger.some(entry => entry.op === 'end'), 'no end written from here');
      assert.deepEqual(recovered, [
        {
          runId: id,
          type: 'run/end',
          data: { status: 'aborted', finishReason: 'cancelled' }
        }
      ]);
    });
  });
});

describe('the layout of the flow editor', () => {
  /** Runs a workflow on fresh storage: the events it sent and the definition it kept. */
  async function runOf(workflow) {
    let out;
    await withStorage(async provider => {
      const { engine, events, definitions } = processOver(provider);
      const started = await engine.start(workflow, { topic: 'Rivers' }, { user: USER });
      await engine.settled(started.executionId);
      const record = await definitions.get(started.executionId);
      out = {
        calls: events.map(event => [event.event, event.nodeId ?? null]),
        hash: started.definitionHash,
        hasLayout: 'layout' in record.definition
      };
    });
    return out;
  }

  it('changes nothing a run does: the same calls, the same definition', async () => {
    const layout = { start: { x: 0, y: 0 }, report: { x: 0, y: 120 } };
    const plain = await runOf(TWO_STEPS);
    const laidOut = await runOf({ ...TWO_STEPS, layout });
    assert.deepEqual(laidOut, plain);
    assert.equal(laidOut.hasLayout, false);
  });
});

describe('the definition store', () => {
  it('stores one definition per execution, under its owner, by hash', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      const record = await store.create(
        'exec-1',
        { ...TWO_STEPS, enabled: true },
        { ownerId: OWNER }
      );
      assert.equal(record.revision, 1);
      assert.equal(record.definitionHash, hashOf(definitionOf(TWO_STEPS)));
      assert.equal('enabled' in record.definition, false, 'only what a run executes');
      assert.equal(record.source.locked, true);
      assert.equal((await provider.documents.get('workflow-definitions', 'exec-1')).ownerId, OWNER);

      await assert.rejects(store.create('exec-1', TWO_STEPS), { code: 'CONFLICT' });
      await assert.rejects(store.get('../x'), { code: 'INVALID_EXECUTION_ID' });
      await assert.rejects(store.get('exec-2'), { code: 'WORKFLOW_DEFINITION_MISSING' });

      // A fresh store reads it from storage.
      const reread = await new DefinitionStore({ documents: () => provider.documents }).get(
        'exec-1'
      );
      assert.deepEqual(reread.definition, record.definition);

      assert.equal(await store.remove('exec-1'), true);
      await assert.rejects(store.get('exec-1'), { code: 'WORKFLOW_DEFINITION_MISSING' });
    });
  });

  it('hashes the same definition the same whatever the key order', () => {
    const reordered = {
      steps: TWO_STEPS.steps,
      schemaVersion: 2,
      results: TWO_STEPS.results,
      name: TWO_STEPS.name,
      id: TWO_STEPS.id
    };
    assert.equal(hashOf(definitionOf(reordered)), hashOf(definitionOf(TWO_STEPS)));
    assert.match(hashOf({}), /^sha256:[a-f0-9]{64}$/);
  });

  it('refuses a definition over the size limit', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      const huge = {
        ...TWO_STEPS,
        steps: [{ ...TWO_STEPS.steps[1], template: 'x'.repeat(MAX_DEFINITION_BYTES) }]
      };
      await assert.rejects(store.create('exec-big', huge), {
        code: 'WORKFLOW_DEFINITION_TOO_LARGE'
      });
    });
  });
});

describe('the plan and the evidence', () => {
  it('lists the steps with their status and what each waits for', () => {
    const record = {
      revision: 1,
      definitionHash: 'sha256:x',
      definition: ASKING,
      source: { locked: true }
    };
    const plan = planOf(record, { steps: { start: { status: 'completed' } } }, { language: 'de' });
    assert.deepEqual(
      plan.steps.map(step => [step.id, step.title, step.status, step.after]),
      [
        ['start', 'Start', 'completed', []],
        ['ask', 'Person fragen', 'pending', []],
        ['report', 'Ergebnis schreiben', 'pending', ['ask']]
      ]
    );
  });

  it('records the workflow definition of a run, also one without a model call', async () => {
    const runLog = {
      readEvents: async () => [
        {
          seq: 1,
          type: 'run/start',
          ts: '2026-12-01T00:00:00Z',
          data: { principal: { id: OWNER } }
        },
        { seq: 2, type: 'run/end', ts: '2026-12-01T00:00:01Z', data: { status: 'completed' } }
      ]
    };
    const built = await buildEvidence({
      runLog,
      runId: 'exec-1',
      summary: {
        status: 'completed',
        workflow: { id: 'brief', definition: 'sha256:abc', revision: 1 }
      }
    });
    assert.deepEqual(built.record.workflow, { id: 'brief', definition: 'sha256:abc', revision: 1 });
    assert.equal(built.record.model, undefined);
    assert.equal(await buildEvidence({ runLog, runId: 'exec-1', summary: {} }), null);
  });
});

describe('the new engine reads no definition from the start data', () => {
  it('no code under server/services/workflow/v2/ names _workflowDefinition but to drop it', () => {
    const root = path.join(REPO_ROOT, 'server/services/workflow/v2');
    const offenders = [];
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) {
          fs.readFileSync(full, 'utf8')
            .split('\n')
            .forEach((line, index) => {
              if (!line.includes('_workflowDefinition')) return;
              // The one allowed use: the start drops a copy a legacy caller sent.
              if (/^\s*_workflowDefinition: _ignoredDefinition,$/.test(line)) return;
              if (/^\s*(\/\/|\*)/.test(line)) return;
              offenders.push(`${path.relative(REPO_ROOT, full)}:${index + 1}`);
            });
        }
      }
    };
    walk(root);
    assert.deepEqual(offenders, []);
  });
});

describe('what the steps of a run used', () => {
  const step = (id, extra = {}) => ({ id, kind: 'agent-step', instructions: 'Do it.', ...extra });
  const worker =
    ({ fail = [] } = {}) =>
    async ({ step: { id } }) => {
      countModelCall({ promptTokens: 100, completionTokens: 10 });
      await new Promise(resolve => setImmediate(resolve));
      countToolCall({ toolId: 'web-search' });
      if (fail.includes(id)) throw new Error('no answer');
      return { output: { text: id, sources: [] } };
    };
  const used = n => ({ inputTokens: 100 * n, outputTokens: 10 * n, toolCalls: n });

  const LOOPING = {
    id: 'looping',
    name: { en: 'Looping' },
    schemaVersion: 2,
    steps: [
      { id: 'start', kind: 'start', inputs: { list: { type: 'json' } } },
      { id: 'each', kind: 'for-each', items: 'input.list', parallel: 2 },
      step('read', { parent: 'each' }),
      step('sum')
    ],
    results: { text: 'steps.sum.output.text' }
  };

  it('is kept per step, a For each with its items, and told to the run list', async () => {
    await withStorage(async provider => {
      const updates = [];
      const { engine, repository, definitions } = processOver(provider, {
        executors: { 'agent-step': worker() }
      });
      engine.registry = () => ({
        updateStatus: (_id, status, fields) => updates.push({ status, usage: fields.usage })
      });
      const { executionId } = await engine.start(
        LOOPING,
        { list: ['a', 'b', 'c'] },
        { user: USER }
      );
      await engine.settled(executionId);
      const stored = await repository.read(executionId);
      assert.equal(stored.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(stored.usage.read, used(3));
      assert.deepEqual(stored.usage.sum, used(1));
      assert.deepEqual(updates.at(-1), { status: WorkflowStatus.COMPLETED, usage: used(4) });

      const plan = planOf(await definitions.get(executionId), stored, {
        usage: await engine.usageOf(executionId)
      });
      assert.deepEqual(plan.usage, used(4));
      assert.deepEqual(Object.fromEntries(plan.steps.map(({ id, usage }) => [id, usage])), {
        start: undefined,
        each: used(3),
        read: used(3),
        sum: used(1)
      });
    });
  });

  it('counts a try that failed, and goes on counting after a restart', async () => {
    await withStorage(async provider => {
      const fail = ['sum'];
      const executors = { 'agent-step': params => worker({ fail })(params) };
      const first = processOver(provider, { executors });
      const { executionId } = await first.engine.start(LOOPING, { list: ['a'] }, { user: USER });
      await first.engine.settled(executionId);
      const failed = await first.repository.read(executionId);
      assert.equal(failed.status, WorkflowStatus.FAILED);
      assert.deepEqual(failed.usage.sum, used(1));

      fail.pop();
      const second = processOver(provider, { executors });
      await second.engine.resumeFromTerminated(executionId, { user: USER });
      await second.engine.settled(executionId);
      const done = await second.repository.read(executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.deepEqual([done.usage.read, done.usage.sum], [used(1), used(2)]);
    });
  });
});
