// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * For each on the new engine (#3788 PR 5, #3774):
 *
 * - the body runs once per item, up to `parallel` items at a time, and the
 *   output lists the items in input order;
 * - `collect` gathers one body output per item, flattened one level; the
 *   coverage of the body outputs is summed; `count` is always filled;
 * - `onItemError: 'skip'` keeps going and lists the failed item; the default
 *   `fail` fails the step and starts no further item; `retries` tries an item
 *   again;
 * - after a restart in the middle of the list, finished items are not run
 *   again; a body step that may change something and was in flight makes the
 *   run need attention, and "Run again" runs only that step of that item;
 * - an Agent step inside a For each runs in a context of its own, and an
 *   Extract names its segments after the item.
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
import { WorkflowEngineV2, isTestRun, noteOf } from '../services/workflow/v2/engine.js';
import { leftOutOf, planOf } from '../services/workflow/v2/plan.js';
import { runStepValuesOf } from '../services/workflow/v2/runStepValues.js';
import { failureOf } from '../services/workflow/v2/failure.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { createExtractStep } from '../services/workflow/v2/steps/ExtractStep.js';
import {
  bodyOf,
  itemsOf,
  loopOutputOf,
  recoverLoopEntry,
  rerunLoopEntry,
  restartLoopEntry,
  unknownItemSteps
} from '../services/workflow/v2/forEach.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';

const USER = { id: 'ada', name: 'Ada', permissions: { models: ['*'] } };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Start with a list of documents, For each with one Extract, then a report. */
function looping({ loop = {}, body = {}, extraBody = [] } = {}) {
  return {
    id: 'loop',
    name: { en: 'Loop' },
    description: { en: 'Reads every document' },
    version: '1.0.0',
    schemaVersion: 2,
    steps: [
      { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
      { id: 'find', kind: 'find-documents', source: 'ifinder', queries: [{ ref: 'input.topic' }] },
      { id: 'each', kind: 'for-each', items: 'steps.find.output.documents', ...loop },
      {
        id: 'extract',
        kind: 'extract',
        parent: 'each',
        documents: 'item',
        instructions: 'Find the claims',
        schema: { type: 'object' },
        ...body
      },
      ...extraBody,
      {
        id: 'report',
        kind: 'write-result',
        name: 'report.md',
        template: '{{count}}',
        variables: { count: 'steps.each.output.count.processed' }
      }
    ],
    results: { text: 'steps.report.output.artifact.text' }
  };
}

const DOCS = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, title: `Doc ${id}`, text: id }));

/** Storage over a scratch directory; removed after `fn`. */
async function withStorage(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-each-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    await fn(provider);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/** One server process over the storage; a second call is the process after a restart. */
function processOver(
  provider,
  { executors = {}, attention = new Map(), docs = DOCS, loadText, busyRetryDelaysMs } = {}
) {
  executors = {
    'find-documents': async () => ({
      output: { documents: docs, coverage: { found: docs.length } }
    }),
    ...executors
  };
  const events = [];
  const ledger = [];
  const repository = new WorkflowStateRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet
  });
  const stateManager = new StateManager({ repository });
  const engine = new WorkflowEngineV2({
    stateManager,
    definitions: new DefinitionStore({ documents: () => provider.documents }),
    stepStates: new StepStateStore({ documents: () => provider.documents }),
    jobs: async () => null,
    events: { emit: (_channel, payload) => events.push(payload) },
    ledger: {
      startRun: async run => ledger.push({ op: 'start', run }),
      endRun: (runId, end) => {
        ledger.push({ op: 'end', runId, end });
        if (end.attention) attention.set(runId, end.attention);
      },
      append: (runId, type, data) => ledger.push({ op: 'append', runId, type, data }),
      flushRun: async () => null,
      resumeRun: async () => null,
      resumeAfterRestart: async () => null
    },
    registry: () => ({ updateStatus: () => {} }),
    controller: async () => ({ startControllerRun }),
    executorFor: kind => (Object.hasOwn(executors, kind) ? executors[kind] : executorFor(kind)),
    evidence: async () => null,
    loadText,
    busyRetryDelaysMs,
    summaries: async () => ({
      async changeAttention(runId, change) {
        const next = change(attention.get(runId) ?? null);
        if (next === undefined) return { changed: false };
        attention.set(runId, next);
        return { changed: true, attention: next };
      }
    })
  });
  return { engine, events, ledger, repository, attention };
}

/**
 * An Extract stand-in: one record per document, a coverage, and the calls it got.
 * `together`: the first calls end only once that many run at the same time, however slow the disk is.
 */
function fakeExtract({ delays = {}, fail = {}, hang = null, together = 1 } = {}) {
  const calls = [];
  let active = 0;
  let most = 0;
  const run = async ({ step, scope, loop }) => {
    const doc = scope.item;
    calls.push({ id: doc.id, number: scope.number, total: scope.total, loop });
    active += 1;
    most = Math.max(most, active);
    try {
      if (hang === doc.id) await new Promise(() => {});
      await until(() => most >= together);
      await new Promise(resolve => setTimeout(resolve, delays[doc.id] ?? 1));
      if (fail[doc.id] > 0) {
        fail[doc.id] -= 1;
        const error = new Error(`no text in ${doc.id}`);
        error.code = 'STEP_INPUT_INVALID';
        throw error;
      }
      return {
        output: {
          records: [{ document: { id: doc.id }, data: { claim: `${doc.id} by ${step.id}` } }],
          coverage: { documents: 1, read: 1, truncated: doc.id === 'b' ? 1 : 0 },
          tainted: true
        }
      };
    } finally {
      active -= 1;
    }
  };
  return { run, calls, most: () => most };
}

/** Wait until `check` holds, yielding to the event loop. */
async function until(check) {
  for (let i = 0; i < 2000; i += 1) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('timed out');
}

describe('For each runs its body once per item', () => {
  it('in input order when parallel, never more than `parallel` at once', async () => {
    await withStorage(async provider => {
      // Earlier items take longer: they end after later ones.
      const extract = fakeExtract({
        delays: { a: 40, b: 30, c: 20, d: 10, e: 5, f: 1 },
        together: 3
      });
      const { engine, repository, events } = processOver(provider, {
        executors: { extract: extract.run }
      });
      const started = await engine.start(
        looping({ loop: { parallel: 3 } }),
        { topic: 'claims' },
        {
          user: USER
        }
      );
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      const output = done.steps.each.output;
      assert.deepEqual(
        output.items.map(entry => entry.records[0].document.id),
        ['a', 'b', 'c', 'd', 'e', 'f']
      );
      assert.equal(extract.most(), 3);
      assert.deepEqual(output.count, { total: 6, processed: 6, failed: 0, skipped: 0 });
      assert.equal(leftOutOf(looping(), done.steps), null);
      assert.deepEqual(output.failed, []);
      assert.deepEqual(output.coverage, { documents: 6, read: 6, truncated: 1 });
      assert.equal(done.results.text, '6');
      // The state of the items is not kept once the step has ended.
      assert.equal(done.steps.each.items, undefined);
      // Every item sees its number and the total.
      assert.deepEqual(
        extract.calls.map(call => [call.id, call.number, call.total]).sort(),
        DOCS.map((doc, i) => [doc.id, i + 1, 6])
      );
      // The calls of one round can arrive in any order, so each is checked by its number.
      for (const call of extract.calls) {
        assert.deepEqual(call.loop, { id: 'each', index: call.number - 1 });
      }
      // One progress row for the loop, ending at "6 of 6 done".
      const progress = events.filter(
        event => event.event === 'workflow.node.progress' && event.nodeId === 'each'
      );
      assert.equal(progress.at(-1).message, '6 of 6 done');
      assert.equal(
        events.some(event => event.event === 'workflow.node.start' && event.nodeId === 'extract'),
        false,
        'a body step is not a row of its own'
      );
    });
  });

  it('loads the text of an on-demand document once, at its turn, and never saves it', async () => {
    await withStorage(async provider => {
      const load = { source: 'ifinder', profile: 'cases', maxChars: 400_000 };
      const docs = ['a', 'b', 'c'].map(id => ({ id, title: `Doc ${id}`, load }));
      const order = [];
      let tries = 0;
      const { engine, repository } = processOver(provider, {
        docs,
        loadText: async (doc, { user, executionId }) => {
          assert.ok(executionId);
          order.push(`load ${doc.id} for ${user.id}`);
          if (doc.id === 'b') {
            tries += 1;
            throw Object.assign(new Error('gone'), { code: 'NOT_FOUND' });
          }
          return { id: doc.id, title: doc.title, text: `SECRET ${doc.id}` };
        },
        executors: {
          extract: async ({ scope }) => {
            order.push(`${scope.item.text} read`);
            return { output: { records: [scope.item.id] } };
          },
          check: async ({ scope }) => {
            order.push(`${scope.item.text} checked`);
            return { output: { verdict: 'pass' } };
          }
        }
      });
      const started = await engine.start(
        looping({
          loop: { onItemError: 'skip', retries: 1, collect: 'steps.extract.output.records' },
          extraBody: [
            { id: 'second', kind: 'check', parent: 'each', target: 'item.text', criteria: ['x'] }
          ]
        }),
        { topic: 'claims' },
        { user: USER }
      );
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(order, [
        'load a for ada',
        'SECRET a read',
        'SECRET a checked',
        'load b for ada',
        'load b for ada',
        'load c for ada',
        'SECRET c read',
        'SECRET c checked'
      ]);
      assert.equal(tries, 2, 'a document that cannot be loaded is tried again as the loop says');
      assert.deepEqual(done.steps.each.output.items, ['a', 'c']);
      assert.equal(done.steps.each.output.failed[0].error.code, 'NOT_FOUND');
      assert.equal(JSON.stringify(done).includes('SECRET'), false);
    });
  });

  it('keeps what each item read and returned after a test run, and does not start it again', async () => {
    await withStorage(async provider => {
      const extract = fakeExtract({ fail: { c: 9 } });
      const { engine, repository } = processOver(provider, { executors: { extract: extract.run } });
      const workflow = looping({ loop: { onItemError: 'skip' } });
      const started = await engine.start(workflow, { topic: 'claims' }, { user: USER, test: true });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(isTestRun(done), true);
      assert.equal(done.steps.each.status, 'completed');
      const valuesOf = options =>
        runStepValuesOf(workflow, done, done.steps, 'extract', { language: 'en', ...options });
      // The item that failed shows first.
      const failed = valuesOf();
      assert.deepEqual(failed.loop, {
        title: 'For each',
        itemsKept: true,
        item: 3,
        total: 6,
        label: 'Doc c'
      });
      assert.deepEqual(failed.error, { code: 'STEP_INPUT_INVALID', message: 'no text in c' });
      const first = valuesOf({ item: 1 });
      assert.deepEqual(first.inputs, [
        { name: 'documents', from: [{ kind: 'item' }], value: DOCS[0], shortened: false }
      ]);
      assert.deepEqual(first.output.value.records[0].data, { claim: 'a by extract' });
    });
  });

  it('takes no test mark from the start data', async () => {
    await withStorage(async provider => {
      const { engine } = processOver(provider, { executors: { extract: fakeExtract().run } });
      const started = await engine.start(
        looping(),
        { topic: 'claims', _workflow: { test: true } },
        { user: USER }
      );
      assert.equal(isTestRun(started), false);
      await engine.settled(started.executionId);
    });
  });

  it('refuses to start an ended test run again', async () => {
    await withStorage(async provider => {
      const extract = fakeExtract({ fail: { a: 9 } });
      const { engine } = processOver(provider, { executors: { extract: extract.run } });
      const started = await engine.start(
        looping(),
        { topic: 'claims' },
        { user: USER, test: true }
      );
      await engine.settled(started.executionId);
      await assert.rejects(
        engine.resumeFromTerminated(started.executionId, { user: USER }),
        error => error.code === 'INVALID_STATE_FOR_RESUME' && /test run/.test(error.message)
      );
    });
  });

  it('collects one output per item, flattened one level, and honours `limit`', async () => {
    await withStorage(async provider => {
      const extract = fakeExtract();
      const { engine, repository } = processOver(provider, { executors: { extract: extract.run } });
      const workflow = looping({ loop: { collect: 'steps.extract.output.records', limit: 4 } });
      const started = await engine.start(workflow, { topic: 'claims' }, { user: USER });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      const output = done.steps.each.output;
      assert.deepEqual(
        output.items.map(record => record.document.id),
        ['a', 'b', 'c', 'd']
      );
      assert.deepEqual(output.count, { total: 6, processed: 4, failed: 0, skipped: 2 });
      // A finished run that left items out says so: it is partly done.
      assert.deepEqual(leftOutOf(workflow, done.steps), { failed: 0, overLimit: 2, total: 6 });
      const plan = planOf({ definition: workflow, revision: 1, definitionHash: 'h' }, done);
      assert.deepEqual(plan.leftOut, { failed: 0, overLimit: 2, total: 6 });
      assert.deepEqual(
        plan.steps.filter(step => step.partial).map(step => step.id),
        ['each']
      );
      assert.equal(extract.calls.length, 4);
    });
  });

  it('shows the text of a step while it runs, when its condition holds', async () => {
    await withStorage(async provider => {
      const notes = {};
      const look = async (at, { executionId, definition }) => {
        const state = await process.repository.read(executionId);
        const { steps } = planOf({ revision: 1, definitionHash: 'h', definition }, state);
        notes[at] = steps.filter(step => step.note).map(step => [step.id, step.note]);
      };
      const extract = fakeExtract();
      const process = processOver(provider, {
        executors: {
          'find-documents': async call => {
            await look('find', call);
            return { output: { documents: DOCS } };
          },
          extract: async call => {
            await look('each', call);
            return extract.run(call);
          }
        }
      });
      const when = { equals: [{ ref: 'input.topic' }, 'claims'] };
      const workflow = looping({
        loop: { progress: { message: 'Reading takes a while.', when } }
      });
      workflow.steps[1].progress = 'Searching…';
      const started = await process.engine.start(workflow, { topic: 'claims' }, { user: USER });
      await process.engine.settled(started.executionId);
      assert.deepEqual(notes, {
        find: [['find', 'Searching…']],
        each: [['each', 'Reading takes a while.']]
      });
      const done = await process.repository.read(started.executionId);
      assert.equal(done.steps.each.note, undefined, 'not kept once the step ended');
      assert.deepEqual(noteOf({ progress: { message: 'x', when } }, { input: {} }), {});
    });
  });

  it('skips a failed item with onItemError skip and lists it', async () => {
    await withStorage(async provider => {
      const extract = fakeExtract({ fail: { c: 9 } });
      const { engine, repository } = processOver(provider, { executors: { extract: extract.run } });
      const workflow = looping({ loop: { onItemError: 'skip', parallel: 2 } });
      const started = await engine.start(workflow, { topic: 'claims' }, { user: USER });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      const output = done.steps.each.output;
      assert.deepEqual(output.count, { total: 6, processed: 6, failed: 1, skipped: 0 });
      assert.deepEqual(leftOutOf(workflow, done.steps), { failed: 1, overLimit: 0, total: 6 });
      assert.equal(output.items.length, 5);
      assert.deepEqual(output.failed, [
        {
          item: DOCS[2],
          index: 2,
          step: 'extract',
          error: { code: 'STEP_INPUT_INVALID', message: 'no text in c' }
        }
      ]);
      // The run view counts the items of the ended For each from its output
      // and names the failed item by its title.
      const each = planOf(
        { revision: 1, definitionHash: 'h', definition: workflow },
        done
      ).steps.find(step => step.id === 'each');
      assert.deepEqual(each.progress, {
        total: 6,
        done: 6,
        failed: 1,
        running: 0,
        waiting: 0,
        skipped: 0
      });
      assert.deepEqual(each.failedItems, [
        {
          number: 3,
          label: 'Doc c',
          step: 'extract',
          stepTitle: 'Extract data',
          code: 'STEP_INPUT_INVALID',
          message: 'no text in c'
        }
      ]);
    });
  });

  it('fails the step at the first failed item by default and starts no further item', async () => {
    await withStorage(async provider => {
      const extract = fakeExtract({ fail: { b: 9 } });
      const { engine, repository, events, ledger } = processOver(provider, {
        executors: { extract: extract.run }
      });
      const started = await engine.start(looping(), { topic: 'claims' }, { user: USER });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.FAILED);
      assert.equal(done.steps.each.status, 'failed');
      assert.equal(done.steps.each.error.code, 'STEP_INPUT_INVALID');
      assert.equal(done.steps.each.error.message, 'Item 2 failed at "Extract data": no text in b');
      assert.deepEqual(
        extract.calls.map(call => call.id),
        ['a', 'b']
      );
      assert.equal(done.steps.report.status, 'pending');
      assert.match(events.at(-1).error.message, /Item 2 failed/);
      // The page names the step inside the For each, and the item.
      const failure = failureOf(done, looping());
      assert.deepEqual(failure, {
        step: {
          id: 'extract',
          kind: 'extract',
          title: { en: 'Extract data', de: 'Daten extrahieren' },
          item: 2
        },
        code: 'STEP_INPUT_INVALID',
        category: 'input'
      });
      // The summary keeps the step without the item's text; the live frame stays as it was.
      const end = ledger.find(entry => entry.op === 'end').end;
      assert.equal(end.failure.stepId, 'extract');
      assert.equal(end.failure.stepKind, 'extract');
      assert.doesNotMatch(JSON.stringify(end.failure), /no text in/);
      assert.equal('failure' in events.at(-1), false);
    });
  });

  it('tries a failed item again `retries` times', async () => {
    await withStorage(async provider => {
      const extract = fakeExtract({ fail: { b: 1 } });
      const { engine, repository } = processOver(provider, { executors: { extract: extract.run } });
      const started = await engine.start(
        looping({ loop: { retries: 1 } }),
        { topic: 'claims' },
        {
          user: USER
        }
      );
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.equal(extract.calls.filter(call => call.id === 'b').length, 2);
      assert.equal(done.steps.each.output.count.failed, 0);
    });
  });

  it('a list it cannot find fails the step', async () => {
    await withStorage(async provider => {
      const { engine, repository } = processOver(provider, {
        executors: { extract: fakeExtract().run }
      });
      const missing = looping({ loop: { items: 'steps.find.output.none' } });
      const one = await engine.start(missing, { topic: 'claims' }, { user: USER });
      await engine.settled(one.executionId);
      const first = await repository.read(one.executionId);
      assert.equal(first.status, WorkflowStatus.FAILED);
      assert.equal(first.steps.each.error.code, 'STEP_INPUT_MISSING');
    });
  });
});

describe('For each after a restart', () => {
  it('goes on in the middle of the list without running a finished item again', async () => {
    await withStorage(async provider => {
      const first = fakeExtract({ hang: 'c' });
      const a = processOver(provider, { executors: { extract: first.run } });
      const started = await a.engine.start(looping(), { topic: 'claims' }, { user: USER });
      // The server stops while the third item is being read.
      await until(() => first.calls.some(call => call.id === 'c'));

      const again = fakeExtract();
      const b = processOver(provider, { executors: { extract: again.run } });
      await b.engine.resumeFromCheckpoint(null, started.executionId);
      await b.engine.settled(started.executionId);
      const done = await b.repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(
        first.calls.map(call => call.id),
        ['a', 'b', 'c']
      );
      assert.deepEqual(
        again.calls.map(call => call.id),
        ['c', 'd', 'e', 'f'],
        'a and b are not read again'
      );
      assert.equal(done.steps.each.output.items.length, 6);
    });
  });

  it('a body step that may change something makes the run need attention; Run again runs only that item step', async () => {
    await withStorage(async provider => {
      const agentCalls = [];
      const agent = ({ hang = null } = {}) =>
        async function fakeAgent({ scope, callId }) {
          agentCalls.push(callId);
          if (scope.item.id === hang) await new Promise(() => {});
          return { output: { text: `note on ${scope.item.id}`, sources: [] } };
        };
      const workflow = looping({
        extraBody: [
          {
            id: 'note',
            kind: 'agent-step',
            parent: 'each',
            instructions: 'Write a note on «claim»',
            // With an integration the step may change something.
            tools: ['tracker'],
            variables: { claim: { ref: 'steps.extract.output.records' } }
          }
        ],
        loop: { collect: 'steps.note.output.text' }
      });
      const docs = DOCS.slice(0, 3);
      const a = processOver(provider, {
        docs,
        executors: { extract: fakeExtract().run, 'agent-step': agent({ hang: 'b' }) }
      });
      const started = await a.engine.start(workflow, { topic: 'claims' }, { user: USER });
      await until(() => agentCalls.includes('each.2.note.1'));

      const attention = new Map();
      const b = processOver(provider, {
        docs,
        executors: { extract: fakeExtract().run, 'agent-step': agent() },
        attention
      });
      await b.engine.resumeFromCheckpoint(null, started.executionId);
      const needs = await b.repository.read(started.executionId);
      assert.equal(needs.status, WorkflowStatus.FAILED);
      assert.equal(needs.attention.code, 'UNKNOWN_OUTCOME');
      assert.deepEqual(needs.attention.needs, [
        {
          kind: 'unknown_outcome',
          callId: 'each.2.note.1',
          toolId: 'workflow-step.agent-step',
          action: 'each'
        }
      ]);
      assert.equal(needs.steps.each.status, 'unknown');
      assert.equal(needs.steps.each.items['0'].status, 'completed');

      const rerun = await b.engine.runAgain(started.executionId, { callId: 'each.2.note.1' });
      assert.equal(rerun.callId, 'each.2.note.2');
      await b.engine.settled(started.executionId);
      const done = await b.repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(done.steps.each.output.items, ['note on a', 'note on b', 'note on c']);
      assert.deepEqual(agentCalls, [
        'each.1.note.1',
        'each.2.note.1',
        'each.2.note.2',
        'each.3.note.1'
      ]);
      // Every call of a step that may change something is on the ledger once, with its item.
      const calls = b.ledger
        .filter(entry => entry.type === 'tool/call')
        .map(entry => entry.data.callId);
      assert.deepEqual(calls, ['each.2.note.2', 'each.3.note.1', 'report.1']);
    });
  });
});

describe('For each when a failed run is restarted', () => {
  it('keeps the finished items and runs only the ones that did not finish', async () => {
    await withStorage(async provider => {
      const extract = fakeExtract({ fail: { c: 1 } });
      const { engine, repository } = processOver(provider, { executors: { extract: extract.run } });
      const started = await engine.start(looping(), { topic: 'claims' }, { user: USER });
      await engine.settled(started.executionId);
      const failed = await repository.read(started.executionId);
      assert.equal(failed.status, WorkflowStatus.FAILED);

      await engine.resumeFromTerminated(started.executionId, { user: USER });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(
        extract.calls.map(call => call.id),
        ['a', 'b', 'c', 'c', 'd', 'e', 'f'],
        'a and b are not read again after the restart'
      );
      assert.equal(done.steps.each.output.items.length, 6);
    });
  });

  it('a step that may change something runs again under a call id of its own', async () => {
    await withStorage(async provider => {
      const callIds = [];
      let failing = true;
      const { engine, repository } = processOver(provider, {
        docs: DOCS.slice(0, 1),
        executors: {
          extract: fakeExtract().run,
          'agent-step': async ({ callId }) => {
            callIds.push(callId);
            if (failing) throw Object.assign(new Error('refused'), { code: 'STEP_INPUT_INVALID' });
            return { output: { text: 'noted', sources: [] } };
          }
        }
      });
      const workflow = looping({
        loop: { retries: 1 },
        extraBody: [
          {
            id: 'note',
            kind: 'agent-step',
            parent: 'each',
            instructions: 'Write a note',
            tools: ['tracker']
          }
        ]
      });
      const { executionId } = await engine.start(workflow, { topic: 'claims' }, { user: USER });
      await engine.settled(executionId);
      failing = false;
      await engine.resumeFromTerminated(executionId, { user: USER });
      await engine.settled(executionId);
      assert.equal((await repository.read(executionId)).status, WorkflowStatus.COMPLETED);
      assert.deepEqual(callIds, ['each.1.note.1', 'each.1.note.2', 'each.1.note.3']);
    });
  });

  it('with two item steps of unknown outcome, Run again for one does not repeat the other', async () => {
    await withStorage(async provider => {
      const agentCalls = [];
      const agent = ({ hang = [] } = {}) =>
        async function fakeAgent({ scope, callId }) {
          agentCalls.push(callId);
          if (hang.includes(scope.item.id)) await new Promise(() => {});
          return { output: { text: `note on ${scope.item.id}`, sources: [] } };
        };
      const workflow = looping({
        extraBody: [
          {
            id: 'note',
            kind: 'agent-step',
            parent: 'each',
            instructions: 'Write a note on «claim»',
            // With an integration the step may change something.
            tools: ['tracker'],
            variables: { claim: { ref: 'steps.extract.output.records' } }
          }
        ],
        loop: { collect: 'steps.note.output.text', parallel: 2 }
      });
      const docs = DOCS.slice(0, 3);
      const a = processOver(provider, {
        docs,
        executors: { extract: fakeExtract().run, 'agent-step': agent({ hang: ['a', 'b'] }) }
      });
      const started = await a.engine.start(workflow, { topic: 'claims' }, { user: USER });
      await until(
        () => agentCalls.includes('each.1.note.1') && agentCalls.includes('each.2.note.1')
      );

      const attention = new Map();
      const b = processOver(provider, {
        docs,
        executors: { extract: fakeExtract().run, 'agent-step': agent() },
        attention
      });
      await b.engine.resumeFromCheckpoint(null, started.executionId);
      const needs = await b.repository.read(started.executionId);
      assert.deepEqual(needs.attention.needs.map(need => need.callId).sort(), [
        'each.1.note.1',
        'each.2.note.1'
      ]);

      await b.engine.runAgain(started.executionId, { callId: 'each.1.note.1' });
      await b.engine.settled(started.executionId);
      const again = await b.repository.read(started.executionId);
      assert.equal(again.status, WorkflowStatus.FAILED);
      assert.equal(again.attention.code, 'UNKNOWN_OUTCOME');
      assert.deepEqual(
        again.attention.needs.map(need => need.callId),
        ['each.2.note.1']
      );
      assert.equal(again.steps.each.status, 'unknown');
      assert.ok(!agentCalls.includes('each.2.note.2'), 'the second write is not repeated');
    });
  });
});

describe('a busy model', () => {
  const busy = () => Object.assign(new Error('Too many requests'), { code: 'RATE_LIMITED' });
  const notes = events => events.map(event => event.message).filter(Boolean);

  it('makes a step wait and try again, and the run page says so', async () => {
    await withStorage(async provider => {
      let tries = 0;
      const { engine, events, repository } = processOver(provider, {
        busyRetryDelaysMs: [1, 2],
        docs: [],
        executors: {
          'find-documents': async () => {
            tries += 1;
            if (tries < 3) throw busy();
            return { output: { documents: [] } };
          }
        }
      });
      const started = await engine.start(looping(), { topic: 'x' }, { user: USER });
      await engine.settled(started.executionId);
      assert.equal(tries, 3);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.equal(
        notes(events).filter(note => note.startsWith('The model or service is busy')).length,
        2
      );
    });
  });

  it('fails the step after the last wait; another error is not tried again', async () => {
    await withStorage(async provider => {
      for (const [error, expected] of [
        [busy(), 3],
        [Object.assign(new Error('No access'), { code: 'AUTH_FAILED' }), 1]
      ]) {
        let tries = 0;
        const { engine, repository } = processOver(provider, {
          busyRetryDelaysMs: [1, 1],
          executors: {
            'find-documents': async () => {
              tries += 1;
              throw error;
            }
          }
        });
        const started = await engine.start(looping(), { topic: 'x' }, { user: USER });
        await engine.settled(started.executionId);
        assert.equal(tries, expected);
        const failed = await repository.read(started.executionId);
        assert.equal(failed.status, WorkflowStatus.FAILED);
        assert.equal(failed.steps.find.error.code, error.code);
      }
    });
  });

  it('is waited for by one item only while it stays busy; an integration call is not repeated', async () => {
    await withStorage(async provider => {
      const tried = [];
      const { engine, repository } = processOver(provider, {
        busyRetryDelaysMs: [1, 1],
        docs: DOCS.slice(0, 3),
        executors: {
          extract: async ({ scope }) => {
            tried.push(scope.item.id);
            throw busy();
          }
        }
      });
      const skipping = looping({ loop: { onItemError: 'skip' } });
      const started = await engine.start(skipping, { topic: 'x' }, { user: USER });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.steps.each.output.failed.length, 3);
      assert.deepEqual(tried, ['a', 'a', 'a', 'b', 'c']);

      let calls = 0;
      const writing = processOver(provider, {
        busyRetryDelaysMs: [1, 1],
        docs: DOCS.slice(0, 1),
        executors: {
          extract: async () => ({ output: { records: [] } }),
          action: async () => {
            calls += 1;
            throw busy();
          }
        }
      });
      const workflow = looping({
        extraBody: [{ id: 'send', kind: 'action', parent: 'each', action: 'mail:send', with: {} }]
      });
      workflow.steps.find(step => step.id === 'each').onItemError = 'skip';
      const { executionId } = await writing.engine.start(workflow, { topic: 'x' }, { user: USER });
      await writing.engine.settled(executionId);
      assert.equal(calls, 1);
    });
  });

  it('keeps the waits used up when another step of the item succeeds', async () => {
    await withStorage(async provider => {
      const tried = [];
      const { engine, events } = processOver(provider, {
        busyRetryDelaysMs: [1, 1],
        docs: DOCS.slice(0, 3),
        executors: {
          extract: async ({ step, scope }) => {
            if (step.id === 'before') return { output: { records: [] } };
            tried.push(scope.item.id);
            throw busy();
          }
        }
      });
      const workflow = looping({ loop: { onItemError: 'skip' } });
      const at = workflow.steps.findIndex(step => step.kind === 'extract');
      const claims = workflow.steps[at];
      workflow.steps.splice(at, 0, { ...claims, id: 'before' });
      workflow.steps[at + 1] = { ...claims, dependsOn: ['before'] };
      const started = await engine.start(workflow, { topic: 'x' }, { user: USER });
      await engine.settled(started.executionId);
      assert.deepEqual(tried, ['a', 'a', 'a', 'b', 'c']);
      assert.equal(notes(events).filter(note => note.includes('is busy')).length, 2);
    });
  });

  it('is waited for once by items that run at the same time, and all go on after it', async () => {
    await withStorage(async provider => {
      for (const recovers of [false, true]) {
        const tried = [];
        const { engine, repository } = processOver(provider, {
          busyRetryDelaysMs: [30, 30],
          docs: DOCS.slice(0, 3),
          executors: {
            extract: async ({ scope }) => {
              tried.push(scope.item.id);
              await new Promise(resolve => setTimeout(resolve, 5));
              if (!recovers || tried.length <= 3) throw busy();
              return { output: { records: [] } };
            }
          }
        });
        const onItemError = recovers ? 'fail' : 'skip';
        const started = await engine.start(
          looping({ loop: { onItemError, parallel: 3 } }),
          { topic: 'x' },
          { user: USER }
        );
        await engine.settled(started.executionId);
        const done = await repository.read(started.executionId);
        assert.equal(done.status, WorkflowStatus.COMPLETED);
        assert.equal(done.steps.each.output.failed?.length ?? 0, recovers ? 0 : 3);
        assert.equal(tried.length, recovers ? 6 : 5, 'one item waits for all');
      }
    });
  });

  it('is no longer waited for once the run is cancelled', async () => {
    await withStorage(async provider => {
      const { engine, events, repository } = processOver(provider, {
        busyRetryDelaysMs: [600_000],
        executors: {
          'find-documents': async () => {
            throw busy();
          }
        }
      });
      const started = await engine.start(looping(), { topic: 'x' }, { user: USER });
      await until(() => notes(events).some(note => note.includes('is busy')));
      await engine.cancel(started.executionId);
      await engine.settled(started.executionId);
      const ended = await repository.read(started.executionId);
      assert.equal(ended.status, WorkflowStatus.CANCELLED);
    });
  });
});

describe('model steps inside a For each', () => {
  it('an Agent step runs in a context of its own; Extract names its segments after the item', async () => {
    const segments = [];
    const runService = {
      async runSegment(_runId, request) {
        segments.push({ mode: request.mode, segment: request.segment ?? null });
        return request.schema
          ? { status: 'ok', runId: 'r', text: '{"claim":"x"}' }
          : { status: 'ok', runId: 'r', text: 'note' };
      }
    };
    const agent = createAgentStep({ runService });
    const extract = createExtractStep({ runService });
    await agent({
      step: { id: 'note', kind: 'agent-step', parent: 'each', instructions: 'Note' },
      scope: {},
      user: USER,
      executionId: 'wf-1',
      loop: { id: 'each', index: 1 }
    });
    await extract({
      step: {
        id: 'extract',
        kind: 'extract',
        parent: 'each',
        documents: 'item',
        instructions: 'x',
        schema: { type: 'object' }
      },
      scope: { item: { id: 'd1', title: 'One', text: 'one' } },
      user: USER,
      executionId: 'wf-1',
      loop: { id: 'each', index: 1 }
    });
    assert.deepEqual(segments, [
      { mode: 'fresh', segment: 'step:note' },
      { mode: 'structured', segment: 'step:each:2:extract:1' }
    ]);
  });
});

describe('the parts of For each', () => {
  const definition = {
    steps: [
      { id: 'start', kind: 'start' },
      { id: 'each', kind: 'for-each', items: 'input.docs' },
      { id: 'write', kind: 'write-result', parent: 'each', after: ['read'] },
      { id: 'read', kind: 'extract', parent: 'each', documents: 'item' }
    ]
  };

  it('orders the body by what each step waits for', () => {
    assert.deepEqual(
      bodyOf(definition, 'each').map(step => step.id),
      ['read', 'write']
    );
  });

  it('takes a single value as a list of one and caps the list', () => {
    assert.deepEqual(itemsOf({ items: 'input.one' }, { input: { one: { id: 'x' } } }), {
      items: [{ id: 'x' }],
      total: 1,
      cut: 0
    });
    assert.deepEqual(itemsOf({ items: 'input.list', limit: 2 }, { input: { list: [1, 2, 3] } }), {
      items: [1, 2],
      total: 2,
      cut: 1
    });
  });

  it('without collect, lists the output of the last body step per finished item', () => {
    const body = bodyOf(definition, 'each');
    const output = loopOutputOf(
      { id: 'each' },
      body,
      ['x', 'y'],
      {
        0: { status: 'completed', steps: { write: { status: 'completed', output: 'X' } } },
        1: { status: 'running', steps: {} }
      },
      { scope: { steps: {} } }
    );
    assert.deepEqual(output.items, ['X']);
    assert.deepEqual(output.count, { total: 2, processed: 1, failed: 0, skipped: 0 });
  });

  it('recovers only the items that ran, and Run again picks out the one item step', () => {
    const body = bodyOf(definition, 'each');
    const readOnly = step => step?.kind === 'extract';
    const { entry, unknown } = recoverLoopEntry(
      {
        status: 'running',
        items: {
          0: { status: 'completed', steps: { read: { status: 'completed' } } },
          1: { status: 'running', steps: { read: { status: 'running' } } },
          2: {
            status: 'running',
            steps: {
              read: { status: 'completed' },
              write: { status: 'running', callId: 'each.3.write.1', attempt: 1 }
            }
          }
        }
      },
      body,
      readOnly,
      'each'
    );
    assert.equal(entry.status, 'unknown');
    assert.equal(entry.items['0'].status, 'completed');
    assert.deepEqual(entry.items['1'].steps.read, { status: 'pending' });
    assert.equal(entry.items['2'].status, 'unknown');
    assert.deepEqual(unknown, [
      { index: 2, stepId: 'write', kind: 'write-result', callId: 'each.3.write.1' }
    ]);
    const again = rerunLoopEntry(entry, 'each.3.write.1');
    assert.equal(again.status, 'pending');
    assert.deepEqual(again.items['2'].steps.write, {
      status: 'pending',
      attempt: 1,
      keyCallId: 'each.3.write.1'
    });
    assert.equal(rerunLoopEntry(entry, 'each.9.write.1'), null);
  });

  it('a restart keeps only the finished items; unknown item steps are listed', () => {
    const entry = {
      status: 'failed',
      attempt: 1,
      startedAt: 't0',
      items: {
        0: { status: 'completed', steps: { read: { status: 'completed' } } },
        1: { status: 'failed', steps: { read: { status: 'failed' } } },
        3: {
          status: 'failed',
          tried: { write: 3 },
          steps: { write: { status: 'failed', callId: 'each.4.write.2', attempt: 2 } }
        },
        2: {
          status: 'unknown',
          steps: { write: { status: 'unknown', callId: 'each.3.write.1', attempt: 1 } }
        }
      }
    };
    assert.deepEqual(restartLoopEntry(entry), {
      status: 'pending',
      attempt: 1,
      startedAt: 't0',
      items: {
        0: entry.items[0],
        // Started over, with attempts no earlier round or run has used.
        2: { tried: { write: 1 }, attemptsBefore: { write: 1 } },
        3: { tried: { write: 3 }, attemptsBefore: { write: 3 } }
      }
    });
    assert.deepEqual(unknownItemSteps(entry, 'each'), [
      { index: 2, stepId: 'write', callId: 'each.3.write.1' }
    ]);
  });

  it('the looping workflow of these tests is a valid version 2 workflow', () => {
    const parsed = workflowConfigSchema.safeParse(looping());
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  });
});

describe('the plan of a run with a For each', () => {
  it('shows a body step with the status of its For each', async () => {
    const plan = planOf(
      { revision: 1, definitionHash: 'h', definition: looping() },
      {
        steps: {
          start: { status: 'completed' },
          find: { status: 'completed' },
          each: { status: 'running' }
        }
      }
    );
    const byId = Object.fromEntries(plan.steps.map(step => [step.id, step]));
    assert.equal(byId.extract.parent, 'each');
    assert.equal(byId.extract.status, 'running');
    assert.equal(byId.report.status, 'pending');
  });
});
