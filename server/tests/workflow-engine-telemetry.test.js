// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the new workflow engine tells telemetry (#4649): one `workflow.run`
 * span per segment with a `workflow.node` span per step, every end of a run
 * counted once, the waiting time for a person across a restart, labels from
 * closed sets only, and nothing of what a run reads, writes or is called.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';
import { SHUTDOWN } from '../services/run/jobs/abortCodes.js';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager } from '../services/workflow/StateManager.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import {
  UNATTENDED_STARTS,
  startedByOf,
  stepOriginOf
} from '../services/workflow/v2/runTelemetry.js';
import { WORKFLOW_STARTS, initializeMetrics, recordWorkflowSave } from '../telemetry/metrics.js';
import { configureSpans, startSpan } from '../telemetry/spans.js';
import { startTurnSpan } from '../telemetry/traces.js';

const SECRET = 'Acme-merger';
const USER = { id: 'ada@example.com', name: 'Ada' };

const exporter = new InMemorySpanExporter();
const tracing = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
const recorded = {};
const instrument = name => {
  const write = (value, labels) => (recorded[name] ??= []).push([value, labels]);
  return { add: write, record: write };
};
const meter = {
  createCounter: instrument,
  createHistogram: instrument,
  createUpDownCounter: instrument,
  createObservableGauge: () => ({ addCallback() {} }),
  createObservableCounter: () => ({ addCallback() {} }),
  createGauge: instrument,
  addBatchObservableCallback() {}
};

let baseDir;
let provider;
before(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(tracing);
  configureSpans({ enabled: true });
  initializeMetrics({ getMeter: () => meter });
  baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-telemetry-'));
  provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
});
after(async () => {
  await provider.shutdown();
  await tracing.shutdown();
  await fsp.rm(baseDir, { recursive: true, force: true });
});
beforeEach(() => {
  exporter.reset();
  for (const name of Object.keys(recorded)) delete recorded[name];
});

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** An engine as one server process builds it; a second one is the process after a restart. */
function engineOf(executors = {}) {
  return new WorkflowEngineV2({
    stateManager: new StateManager({
      repository: new WorkflowStateRepository({
        documents: provider.documents,
        locks: provider.locks,
        logger: quiet
      })
    }),
    definitions: new DefinitionStore({ documents: () => provider.documents }),
    stepStates: new StepStateStore({ documents: () => provider.documents }),
    jobs: async () => null,
    events: { emit() {} },
    ledger: { append() {}, endRun() {} },
    registry: () => ({ updateStatus() {} }),
    controller: async () => ({ startControllerRun: async () => null }),
    interactions: async () => ({ listPending: async () => [] }),
    executorFor: kind => executors[kind] ?? executorFor(kind),
    evidence: async () => null
  });
}

const report = {
  id: 'report',
  kind: 'write-result',
  title: { en: `Report on ${SECRET}` },
  name: `${SECRET}.md`,
  template: '# {{topic}}',
  variables: { topic: 'input.topic' }
};
const start = { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } };
const WRITING = {
  id: 'brief',
  name: { en: `Brief ${SECRET}` },
  schemaVersion: 2,
  steps: [start, report],
  results: { text: 'steps.report.output.artifact.text' }
};
const ASKING = {
  ...WRITING,
  id: 'asking',
  steps: [
    start,
    { id: 'ask', kind: 'ask-person', question: { en: `Go on with ${SECRET}?` } },
    { ...report, after: ['ask'] }
  ]
};
const waits = { 'ask-person': async ({ step }) => ({ wait: { question: step.question } }) };

const spans = name =>
  exporter
    .getFinishedSpans()
    .filter(span => span.name === name || span.name.startsWith(`${name} `));
const executions = () => (recorded['ihub.workflow.executions'] || []).map(([, labels]) => labels);
const nodes = () => (recorded['ihub.workflow.node.duration'] || []).map(([, labels]) => labels);
const ended = (outcome, startedBy = 'person') => ({
  'ihub.workflow.outcome': outcome,
  'ihub.workflow.started_by': startedBy
});

async function runToEnd(engine, workflow, options = {}) {
  const { executionId } = await engine.start(
    workflow,
    { topic: SECRET },
    { user: USER, ...options }
  );
  await engine.settled(executionId);
  return executionId;
}

describe('the new workflow engine and telemetry', () => {
  it('records a run and its steps, with nothing of what they hold', async () => {
    const id = await runToEnd(engineOf(), WRITING);
    const [run] = spans('workflow.run');
    assert.equal(run.attributes['ihub.workflow.execution_id'], id);
    assert.equal(run.attributes['ihub.workflow.status'], 'completed');
    assert.equal(run.attributes['ihub.workflow.started_by'], 'person');
    assert.equal(run.attributes['ihub.workflow.resumed'], false);
    assert.deepEqual(
      spans('workflow.node').map(span => [span.name, span.parentSpanContext.spanId]),
      [
        ['workflow.node start', run.spanContext().spanId],
        ['workflow.node write-result', run.spanContext().spanId]
      ]
    );
    assert.deepEqual(executions(), [ended('completed')]);
    assert.equal(recorded['ihub.workflow.duration'].length, 1);
    assert.deepEqual(nodes(), [
      { 'ihub.workflow.node.type': 'start', 'ihub.workflow.outcome': 'ok' },
      { 'ihub.workflow.node.type': 'write-result', 'ihub.workflow.outcome': 'ok' }
    ]);
    const sent = JSON.stringify([
      exporter
        .getFinishedSpans()
        .map(span => [span.name, span.attributes, span.events, span.status]),
      recorded
    ]);
    assert.equal(sent.includes(SECRET), false);
    assert.equal(sent.includes(USER.id), false);
  });

  it('a failed step fails its span and the run with the code, never the message', async () => {
    const failing = {
      'write-result': async () => {
        throw Object.assign(new Error(`cannot write ${SECRET}`), { code: 'STEP_WRITE_FAILED' });
      }
    };
    const engine = engineOf(failing);
    const id = await runToEnd(engine, WRITING);
    for (const span of [spans('workflow.run')[0], spans('workflow.node write-result')[0]]) {
      assert.equal(span.attributes['error.type'], 'STEP_WRITE_FAILED');
      assert.equal(span.status.message, undefined);
      assert.deepEqual(span.events, []);
    }
    assert.deepEqual(executions(), [ended('failed')]);
    assert.equal(nodes().at(-1)['ihub.workflow.outcome'], 'error');

    // Started again, it is a new trace that links to the segment that failed.
    failing['write-result'] = undefined;
    await engine.resumeFromTerminated(id, { user: USER });
    await engine.settled(id);
    const [first, second] = spans('workflow.run');
    assert.equal(second.links[0].context.spanId, first.spanContext().spanId);
    assert.deepEqual(executions(), [ended('failed'), ended('completed')]);
  });

  it('measures the wait for a person and links the segments across a restart', async () => {
    const id = await runToEnd(engineOf(waits), ASKING, { triggeredBy: 'webhook' });
    assert.deepEqual(executions(), [ended('paused', 'webhook')]);
    assert.equal(recorded['ihub.hitl.wait.duration'], undefined);

    const second = engineOf(waits);
    const request = startSpan('request');
    await request.run(() => second.resume(id, { stepId: 'ask', answer: SECRET }));
    await second.settled(id);
    request.end();
    const [before, after] = spans('workflow.run');
    assert.equal(after.attributes['ihub.workflow.resumed'], true);
    assert.equal(after.parentSpanContext, undefined, 'not a child of the request that answered');
    assert.equal(after.links[0].context.spanId, before.spanContext().spanId);
    assert.equal(recorded['ihub.hitl.wait.duration'].length, 1);
    assert.deepEqual(executions(), [ended('paused', 'webhook'), ended('completed', 'webhook')]);
  });

  it('counts a run that fails because its owner is gone when it is answered', async () => {
    const owner = { ...USER, authMode: 'local', groups: ['users'] };
    const engine = engineOf(waits);
    engine.resolveActor = () => ({ ok: false, code: 'ACTOR_GONE', message: `${USER.id} is gone` });
    const id = await runToEnd(engine, ASKING, { user: owner, triggeredBy: 'schedule' });
    await engine.resume(id, { stepId: 'ask', answer: 'yes' });
    await engine.settled(id);
    assert.deepEqual(executions(), [ended('paused', 'schedule'), ended('failed', 'schedule')]);
    assert.equal(recorded['ihub.workflow.duration'].length, 1);
  });

  it('says for every trigger that it started the run', async () => {
    for (const kind of UNATTENDED_STARTS) {
      await runToEnd(engineOf(), WRITING, { triggeredBy: kind });
      assert.ok(WORKFLOW_STARTS.includes(kind), kind);
      assert.deepEqual(executions().at(-1), ended('completed', kind));
    }
  });

  it('tells every step what started the run, also after an answer; a mail counts as outside input', async () => {
    const origins = [];
    const engine = engineOf({
      ...waits,
      'write-result': async ({ origin }) => {
        origins.push(origin);
        return { output: { artifact: { text: '' } } };
      }
    });
    for (const triggeredBy of [undefined, ...UNATTENDED_STARTS]) {
      const id = await runToEnd(engine, ASKING, { triggeredBy });
      await engine.resume(id, { stepId: 'ask', answer: 'yes' });
      await engine.settled(id);
    }
    assert.deepEqual(origins, ['person', 'schedule', 'webhook', 'webhook']);
    assert.equal(stepOriginOf('api'), 'person');
  });

  it('counts a run that is cancelled while it waits, without a duration', async () => {
    const engine = engineOf(waits);
    const id = await runToEnd(engine, ASKING);
    await engine.cancel(id);
    assert.deepEqual(executions(), [ended('paused'), ended('cancelled')]);
    assert.equal(recorded['ihub.workflow.duration'].length, 1);
    // Nobody answered: the run counts as abandoned, once.
    assert.deepEqual(recorded['ihub.workflow.abandoned'], [
      [1, { 'ihub.workflow.started_by': 'person' }]
    ]);
  });

  it('counts every start once, by what started it, and an answered run as not abandoned', async () => {
    const engine = engineOf(waits);
    const id = await runToEnd(engine, ASKING);
    await engine.resume(id, { stepId: 'ask', answer: 'yes' });
    await engine.settled(id);
    await runToEnd(engine, WRITING, { test: true });
    assert.deepEqual(recorded['ihub.workflow.starts'], [
      [1, { 'ihub.workflow.started_by': 'person' }],
      [1, { 'ihub.workflow.started_by': 'test' }]
    ]);
    assert.equal(recorded['ihub.workflow.abandoned'], undefined);
    const { waits: waited } = await engine.stateManager.get(id);
    assert.equal(waited.length, 1);
    assert.ok(Number.isInteger(waited[0]) && waited[0] >= 0);
  });

  it('counts a save by closed sets only: anything a client sends besides them is other', () => {
    recordWorkflowSave({ scope: 'personal', save: 'created', builtBy: 'chat' });
    recordWorkflowSave({ scope: 'admin', save: 'changed', builtBy: SECRET });
    recordWorkflowSave({ scope: 'admin', save: 'changed', builtBy: ['chat', SECRET] });
    const labels = (scope, save, builtBy) => ({
      'ihub.workflow.scope': scope,
      'ihub.workflow.save': save,
      'ihub.workflow.built_by': builtBy
    });
    assert.deepEqual(recorded['ihub.workflow.saves'], [
      [1, labels('personal', 'created', 'chat')],
      [1, labels('admin', 'changed', 'other')],
      [1, labels('admin', 'changed', 'other')]
    ]);
  });

  it('a run cancelled while a step runs is stopped, not failed, and counts once', async () => {
    let release;
    let reached;
    const running = new Promise(resolve => (reached = resolve));
    const engine = engineOf({
      'write-result': () => {
        reached();
        return new Promise(resolve => (release = () => resolve({ output: SECRET })));
      }
    });
    const { executionId } = await engine.start(WRITING, { topic: 'x' }, { user: USER });
    await running;
    await engine.cancel(executionId);
    release();
    await engine.settled(executionId);
    assert.deepEqual(executions(), [ended('cancelled')]);
    assert.equal(nodes().at(-1)['ihub.workflow.outcome'], 'cancelled');
    const [run] = spans('workflow.run');
    assert.equal(run.attributes['ihub.aborted'], true);
    assert.equal(run.attributes['error.type'], undefined);
  });

  it('a job put back at a shutdown is interrupted; the next holder counts its end', async () => {
    let release;
    let reached;
    const running = new Promise(resolve => (reached = resolve));
    const first = engineOf({
      start: () => {
        reached();
        return new Promise(resolve => (release = () => resolve({ output: { topic: 'x' } })));
      }
    });
    first.defer = () => {};
    const { executionId } = await first.start(WRITING, { topic: 'x' }, { user: USER });
    const shutdown = new AbortController();
    const job = first.runJob(executionId, { epoch: 1, signal: shutdown.signal });
    await running;
    shutdown.abort({ code: SHUTDOWN });
    release();
    assert.deepEqual(await job, { release: true });
    assert.deepEqual(executions(), [ended('interrupted')]);

    const resume = { attempt: 2, reason: 'takeover' };
    await engineOf().runJob(executionId, { epoch: 2, resume });
    assert.deepEqual(executions(), [ended('interrupted'), ended('completed')]);
    const [before, after] = spans('workflow.run');
    assert.equal(before.attributes['error.type'], undefined);
    assert.equal(after.links[0].context.spanId, before.spanContext().spanId);
  });

  it('gives every step of a For each a span of its own, under the For each', async () => {
    const engine = engineOf({
      'find-documents': async () => ({ output: { documents: [{ id: 'a' }, { id: 'b' }] } })
    });
    await runToEnd(engine, {
      ...WRITING,
      id: 'each',
      steps: [
        start,
        { id: 'find', kind: 'find-documents', query: SECRET },
        { id: 'loop', kind: 'for-each', items: 'steps.find.output.documents' },
        { ...report, id: 'part', parent: 'loop' }
      ],
      results: {}
    });
    const [loop] = spans('workflow.node for-each');
    const items = spans('workflow.node write-result');
    assert.deepEqual(items.map(span => span.attributes['ihub.workflow.item']).sort(), [1, 2]);
    for (const span of items) {
      assert.equal(span.parentSpanContext.spanId, loop.spanContext().spanId);
    }
  });

  it('leaves the step ids of a plan its model wrote off the spans', async () => {
    await runToEnd(engineOf(), WRITING, { planned: true, plan: { goal: SECRET } });
    assert.ok(spans('workflow.node').length > 0);
    for (const span of spans('workflow.node')) {
      assert.equal(span.attributes['ihub.workflow.node.id'], undefined);
    }
  });
});

describe('what started a run', () => {
  it('is one of a closed set', () => {
    assert.equal(startedByOf({ user: USER }), 'person');
    assert.equal(startedByOf({ user: USER, triggeredBy: 'schedule' }), 'schedule');
    assert.equal(startedByOf({ user: USER, test: true }), 'test');
    assert.equal(startedByOf({ user: { id: 'c', isOAuthClient: true } }), 'api');
    assert.equal(startedByOf({ user: { id: 's', authMode: 'service' } }), 'other');
  });

  it('is the schedule, MCP client or A2A agent whose turn starts the workflow', () => {
    const turn = trigger => startTurnSpan({ appId: 'a', trigger, metrics: false });
    for (const trigger of ['schedule', 'mcp', 'a2a']) {
      assert.equal(
        turn(trigger).run(() => startedByOf({ user: USER })),
        trigger
      );
      // Also from an agent that turn started.
      assert.equal(
        turn(trigger).run(() => turn('agent').run(() => startedByOf({ user: USER }))),
        trigger
      );
    }
    assert.equal(
      turn('user').run(() => startedByOf({ user: USER })),
      'person'
    );
  });
});
