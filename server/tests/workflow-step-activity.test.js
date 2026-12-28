// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What each step of a workflow run does, as the plan route and a chat opened
 * again show it:
 *
 * - the events of a step's model work carry the step, also when steps run side
 *   by side with the same call ids; a chat turn's events carry nothing;
 * - `stepActivitiesOf` gives each step its rows, reads the run of a step with
 *   a fresh context, says how long the model is awaited and bounds the list;
 * - an action and the searches of Find documents are recorded as calls;
 * - a chat that waits for a workflow gives its run, steps and question to a
 *   client that comes back.
 *
 * Run: node --test server/tests/workflow-step-activity.test.js
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RUN_LOG_EVENTS } from '../../shared/runEvents.js';
import { createStreamState, getRun, reduceRunEvents } from '../../shared/run/runReducer.js';
import { buildWorkflowSteps, planRunIdOf } from '../../shared/run/runActivity.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import runLog, { newRunId } from '../services/loop/RunLog.js';
import { RunStreamEmitter } from '../services/loop/RunStream.js';
import { withSegment } from '../services/loop/segmentScope.js';
import { recordStepCall } from '../services/run/stepCall.js';
import { RunService } from '../services/run/RunService.js';
import { buildChatResume } from '../services/chat/chatResume.js';
import {
  forgetRunningWorkflow,
  keepRunningWorkflow,
  runningWorkflowFrames,
  setRunningWorkflowQuestion
} from '../services/workflow/chatBridge.js';
import {
  createStepActivityReader,
  MAX_CHILD_RUNS,
  MAX_STEP_ROWS,
  stepActivitiesOf
} from '../services/workflow/v2/stepActivity.js';
import { initializeMetrics } from '../telemetry/metrics.js';
import { createFindDocumentsStep } from '../services/workflow/v2/steps/FindDocumentsStep.js';

const USER = { id: 'ada', name: 'Ada' };
let baseDir;

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-step-activity-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
});

after(async () => {
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const startRun = async (kind = 'workflow') =>
  (await runLog.startRun({ kind, runId: newRunId(kind), user: USER })).runId;

/** One tool call as the agent loop records it. */
function call(runId, callId, { step = 0, open = false, ...display } = {}) {
  const base = { step, callId, toolId: display.toolId || 'web-search' };
  runLog.append(runId, RUN_LOG_EVENTS.TOOL_CALL, {
    name: base.toolId,
    args: { query: `query of ${callId}` },
    activityKind: 'search',
    activityOrigin: 'web',
    ...display,
    ...base
  });
  if (open) return;
  runLog.append(runId, RUN_LOG_EVENTS.TOOL_RESULT, {
    ...base,
    name: base.toolId,
    resultPreview: 'SECRET RESULT',
    durationMs: 12,
    resultCount: 3
  });
}

const answer = (runId, step = 1) =>
  runLog.append(runId, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, {
    step,
    content: 'The answer',
    toolCalls: [],
    finishReason: 'stop'
  });

async function activities(runId, steps, extra = {}) {
  await runLog.flush();
  return stepActivitiesOf({ runId, steps, runLog, ...extra });
}

const running = id => ({ id, status: 'running' });

describe('the step an event belongs to', () => {
  it('is on the events of the run in the step, not on those of another run', async () => {
    const runId = await startRun();
    const other = await startRun('chat');
    await withSegment({ runId, segment: 'step:a', stepId: 'a' }, async () => {
      await new Promise(resolve => setImmediate(resolve));
      call(runId, 'c1');
      call(other, 'c1');
    });
    call(runId, 'c2');
    await runLog.flush();
    const marks = async id =>
      (await runLog.readEvents(id))
        .filter(event => event.type === RUN_LOG_EVENTS.TOOL_CALL)
        .map(event => event.data.stepId);
    assert.deepEqual(await marks(runId), ['a', undefined]);
    assert.deepEqual(await marks(other), [undefined]);
  });
});

describe('what each step did', () => {
  it('keeps two steps apart that run side by side with the same call ids', async () => {
    const runId = await startRun();
    await Promise.all(
      ['a', 'b'].map(stepId =>
        withSegment({ runId, segment: `step:${stepId}`, stepId }, async () => {
          call(runId, 'call_0', stepId === 'b' ? { open: true } : {});
          await new Promise(resolve => setImmediate(resolve));
          if (stepId === 'a') answer(runId);
        })
      )
    );
    const found = await activities(runId, [
      { id: 'a', status: 'completed' },
      running('b'),
      { id: 'c', status: 'pending' }
    ]);
    assert.equal(found.get('a').items.length, 1);
    assert.equal(found.get('a').items[0].status, 'completed');
    assert.equal(found.get('b').items.length, 1);
    assert.equal(found.get('b').items[0].status, 'running');
    assert.equal(found.has('c'), false, 'a step that did nothing has no entry');
    assert.doesNotMatch(JSON.stringify([...found]), /SECRET RESULT/);
  });

  it('says how long a running step waits for its model, and no more once it answered', async () => {
    const runId = await startRun();
    withSegment({ runId, segment: 'step:a', stepId: 'a' }, () => call(runId, 'c1'));
    const waiting = await activities(runId, [running('a')], { now: Date.now() + 5000 });
    assert.ok(waiting.get('a').waitingMs >= 5000);
    withSegment({ runId, segment: 'step:a', stepId: 'a' }, () => answer(runId));
    const done = await activities(runId, [running('a')]);
    assert.equal(done.get('a').waitingMs, undefined);
  });

  it('ends the rows of a body step whose turn in the next round has not come', async () => {
    // "Checked task" round 3: the review of round 2 ended on an open call and
    // showed as running while only the work ran.
    const runId = await startRun();
    withSegment({ runId, segment: 'step:review', stepId: 'review' }, () =>
      call(runId, 'c1', { open: true })
    );
    const found = await activities(runId, [{ id: 'review', status: 'pending' }], {
      now: Date.now() + 5000
    });
    assert.equal(found.get('review').waitingMs, undefined);
    assert.ok(found.get('review').items.every(item => item.status !== 'running'));
  });

  it('reads the run of its own a step with a fresh context works in', async () => {
    const runId = await startRun();
    const childRunId = await startRun();
    runLog.append(runId, RUN_LOG_EVENTS.SEGMENT_START, {
      segment: 'step:a',
      stepId: 'a',
      purpose: 'workflow-step',
      childRunId
    });
    call(childRunId, 'c1');
    const found = await activities(runId, [running('a')]);
    assert.equal(found.get('a').items.length, 1);
  });

  it('shows the newest rows of a long step and counts the others', async () => {
    const runId = await startRun();
    withSegment({ runId, segment: 'step:a', stepId: 'a' }, () => {
      for (let i = 0; i < MAX_STEP_ROWS + 5; i += 1) call(runId, `c${i}`, { step: i });
    });
    const { items, more } = (await activities(runId, [{ id: 'a', status: 'completed' }])).get('a');
    assert.ok(items.length <= MAX_STEP_ROWS);
    assert.equal(items.length + more, MAX_STEP_ROWS + 5);
    assert.match(items.at(-1).id, /c54$/);
  });

  it('says how many earlier items of a For each were not read', async () => {
    const runId = await startRun();
    for (let i = 0; i < MAX_CHILD_RUNS + 3; i += 1) {
      const childRunId = await startRun();
      runLog.append(runId, RUN_LOG_EVENTS.SEGMENT_START, {
        segment: `step:a:${i}`,
        stepId: 'a',
        purpose: 'workflow-step',
        childRunId
      });
      call(childRunId, `c${i}`);
    }
    const found = (await activities(runId, [{ id: 'a', status: 'completed' }])).get('a');
    assert.equal(found.items.length, MAX_CHILD_RUNS);
    assert.equal(found.moreRuns, 3);
    assert.equal(found.more, undefined);
  });

  it('leaves out the entry the engine writes for a step itself', async () => {
    const runId = await startRun();
    runLog.append(runId, RUN_LOG_EVENTS.TOOL_CALL, {
      step: 0,
      callId: 'engine#1',
      toolId: 'workflow-step',
      name: 'workflow-step',
      args: {}
    });
    assert.equal((await activities(runId, [running('a')])).size, 0);
  });

  it('reuses a read for a while, and reads again when a step moves on', async () => {
    let now = 0;
    let reads = 0;
    const read = createStepActivityReader({
      read: async () => {
        reads += 1;
        now += 10;
        return new Map();
      },
      clock: () => now
    });
    const ask = status => read({ runId: 'r', steps: [{ id: 'a', status }] });
    await ask('running');
    now += 100;
    await ask('running');
    assert.equal(reads, 1);
    await ask('completed');
    assert.equal(reads, 2);
    now += 201;
    await ask('completed');
    assert.equal(reads, 3);
  });
});

it('counts the lookups of the step-activity cache, without labels', async () => {
  const counted = [];
  const gauges = {};
  const instrument = name => ({
    addCallback: callback => (gauges[name] = callback),
    add: (value, labels) => counted.push([name.split('.').at(-1), value, labels]),
    record() {}
  });
  // The route makes its reader before telemetry is initialised.
  const read = createStepActivityReader({ read: async () => new Map(), clock: () => 0 });
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: instrument
    })
  });
  const params = runId => ({ runId, steps: [running('a')] });
  await Promise.all([read(params('r0')), read(params('r0'))]);
  for (let i = 1; i <= 200; i += 1) await read(params(`r${i}`));
  const of = kind => counted.filter(([name]) => name === kind);
  assert.equal(of('hits').length, 1);
  assert.equal(of('misses').length, 201);
  assert.equal(of('evictions').length, 1);
  assert.ok(counted.every(([, value, labels]) => value === 1 && labels === undefined));
  let size;
  gauges['ihub.workflow.step_activity.cache.entries']({ observe: value => (size = value) });
  assert.equal(size, 200);
});

describe('the calls a step makes itself', () => {
  it('records an action with its result, and a refused one with its error', async () => {
    const runId = await startRun();
    const end = recordStepCall(runId, {
      stepId: 'send',
      toolId: 'crm__update',
      display: {
        title: 'Update contact',
        integration: 'CRM',
        activityKind: 'tool',
        activityOrigin: 'integration'
      },
      args: { id: 7 }
    });
    const open = (await activities(runId, [running('send')])).get('send');
    assert.equal(open.items[0].status, 'running');
    assert.equal(open.waitingMs, undefined);
    end({ error: new Error('The CRM refused it') });
    end({ result: 'counts only once' });
    const { items } = (await activities(runId, [{ id: 'send', status: 'failed' }])).get('send');
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'error');
    assert.match(JSON.stringify(items[0]), /CRM/);
  });

  it('does not fail the step when the ledger refuses the record', () => {
    const broken = {
      append() {
        throw new Error('disk full');
      }
    };
    assert.doesNotThrow(() =>
      recordStepCall('r', { stepId: 'a', toolId: 't' }, broken)({ result: 1 })
    );
  });

  it('is recorded by an action of the run service', async () => {
    const appended = [];
    const tool = {
      id: 'e2e-counter__write',
      title: { en: 'Count' },
      _integration: { instanceId: 'e2e-counter', action: 'write' },
      sideEffect: 'read',
      approval: 'never'
    };
    const service = new RunService({
      toolsForApp: async () => [tool],
      runLog: { append: (runId, type, data) => appended.push({ runId, type, data }) }
    });
    await service
      .runAction('wf-exec-1', {
        stepId: 'count',
        principal: {
          id: 'ada',
          groups: [],
          permissions: { models: ['*'], apps: ['*'], integrations: ['*'] }
        },
        action: 'e2e-counter:write',
        args: { key: 'k' }
      })
      .catch(() => {});
    assert.deepEqual(
      appended.map(entry => entry.type),
      [RUN_LOG_EVENTS.TOOL_CALL, RUN_LOG_EVENTS.TOOL_RESULT]
    );
    assert.equal(appended[0].runId, 'wf-exec-1');
    assert.equal(appended[0].data.stepId, 'count');
    assert.deepEqual(appended[0].data.args, { key: 'k' });
  });

  it('lists each search of Find documents with what it found', async () => {
    const recorded = [];
    const run = createFindDocumentsStep({
      sources: {
        ifinder: {
          search: async ({ query }) => {
            if (query === 'broken') throw new Error('unreachable');
            return { results: [{ id: 'd1', title: 'Contract' }], totalFound: 1 };
          }
        }
      },
      recordCall: (runId, callData) => {
        const entry = { runId, ...callData };
        recorded.push(entry);
        return end => Object.assign(entry, { end });
      }
    });
    const find = queries =>
      run({
        step: { id: 'find', kind: 'find-documents', source: 'ifinder', profile: 'p', queries },
        scope: { input: {} },
        user: USER,
        executionId: 'wf-exec-1',
        language: 'en'
      });
    await find(['rent']);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].stepId, 'find');
    assert.deepEqual(recorded[0].args, { query: 'rent' });
    assert.equal(recorded[0].display.activityOrigin, 'ifinder');
    assert.equal(recorded[0].end.resultCount, 1);
    assert.equal(recorded[0].end.sources[0].title, 'Contract');
    await assert.rejects(find(['broken']));
    assert.match(recorded[1].end.error.message, /unreachable/);
  });
});

describe('a chat opened again while its plan runs', () => {
  const WORKFLOW = {
    id: 'plan',
    schemaVersion: 2,
    steps: [
      { id: 'start', kind: 'start' },
      { id: 'read', kind: 'agent', title: 'Read the tickets' },
      { id: 'write', kind: 'agent', title: 'Write the digest' }
    ]
  };
  const state = {
    executionId: 'wf-exec-plan',
    completedNodes: ['start', 'read'],
    currentNodes: ['write']
  };
  const keep = (chatId, parentRunId) =>
    keepRunningWorkflow(chatId, {
      executionId: state.executionId,
      workflowId: 'plan',
      parentRunId,
      planned: true,
      workflow: WORKFLOW,
      workflowName: 'Digest',
      language: 'en',
      engine: { stateManager: { get: async () => state } }
    });

  it('gets the plan, its steps and the question it waits on with the resume', async () => {
    const chatId = 'chat-plan-back';
    const runId = await startRun('chat');
    const stream = new RunStreamEmitter({ streamId: chatId, runId });
    stream.emit('run/started', { kind: 'chat', refs: { chatId } });
    keep(chatId, runId);
    setRunningWorkflowQuestion(chatId, state.executionId, {
      id: 'q1',
      runId: state.executionId,
      kind: 'question',
      origin: 'node',
      createdAt: '2026-12-22T10:00:00.000Z',
      status: 'pending',
      prompt: { message: 'Which week?' },
      source: { type: 'workflow', executionId: state.executionId }
    });
    const { frames } = await buildChatResume({ chatId, runId });
    const folded = reduceRunEvents(createStreamState(), [
      { v: 2, seq: 0, runId, type: 'run/started', data: { kind: 'chat', refs: { chatId } } },
      ...frames
    ]);
    const child = getRun(folded, state.executionId);
    assert.equal(child.parentRunId, runId);
    assert.equal(child.status, 'paused');
    assert.equal(child.pendingInteractionId, 'q1');
    assert.equal(planRunIdOf(getRun(folded, runId), [child]), state.executionId);
    assert.deepEqual(
      buildWorkflowSteps(child).map(step => [step.nodeId, step.status]),
      [
        ['read', 'completed'],
        ['write', 'running']
      ]
    );
    // Once answered, the question does not come back.
    setRunningWorkflowQuestion(chatId, state.executionId, null);
    const later = await runningWorkflowFrames(chatId, runId);
    assert.ok(!later.some(frame => frame.type === 'interaction/raised'));
    forgetRunningWorkflow(chatId, state.executionId);
  });

  it('names the message an @mention answers, as its first start did', async () => {
    const chatId = 'chat-mention-back';
    keepRunningWorkflow(chatId, {
      executionId: state.executionId,
      workflowId: 'plan',
      parentRunId: null,
      messageId: 'msg-1',
      planned: false,
      workflow: WORKFLOW,
      workflowName: 'Digest',
      language: 'en',
      engine: { stateManager: { get: async () => state } }
    });
    const [started] = await runningWorkflowFrames(chatId);
    assert.equal(started.data.refs.messageId, 'msg-1');
    forgetRunningWorkflow(chatId, state.executionId);
  });

  it('gives nothing for another chat run, and nothing once the plan ended', async () => {
    keep('chat-plan-other', 'chat-run-1');
    assert.deepEqual(await runningWorkflowFrames('chat-plan-other', 'chat-run-2'), []);
    forgetRunningWorkflow('chat-plan-other', 'wf-exec-older');
    assert.equal((await runningWorkflowFrames('chat-plan-other', 'chat-run-1')).length, 3);
    forgetRunningWorkflow('chat-plan-other', state.executionId);
    assert.deepEqual(await runningWorkflowFrames('chat-plan-other', 'chat-run-1'), []);
  });
});
