// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The chokepoints of the loop for a run of a job (`run/jobs/fencing.js`): the
 * loop runs in the async context of a hold, as the executor runs a host, and
 * the hold's store says which epoch is the highest one.
 *
 * - The order at a tool that may change something: the call is on disk with
 *   its epoch, then the holder is checked, then the tool runs.
 * - Stall before the flush (the model returned a write call, the pause comes
 *   before the ledger write): the new holder, another process, asks the model
 *   again and runs its call; the old holder flushes, fails the check and
 *   aborts; the counter is 1, and the old holder's late records are left out
 *   of the journal a further resume reads.
 * - Takeover between the flush and the check: the holder runs nothing (the
 *   counter stays 0); the new holder finds the call without a result.
 * - Stall between the check and the tool (longer than the takeover): the
 *   tool runs once, late (the counter is 1). The journal the new holder
 *   resumes from holds the call without a result, and the old holder's late
 *   result is left out of it: the disposition table of `resume.js` stops such
 *   a run with `UNKNOWN_OUTCOME` and runs nothing (`run/jobs/resume.test.js`).
 * - A holder taken over between two model calls sends no second request.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentLoop } from '../../services/loop/AgentLoop.js';
import { RunLog } from '../../services/loop/RunLog.js';
import { RunLedgerStore } from '../../services/loop/runLedgerStore.js';
import { FilesystemAppendLog } from '../../storage/providers/filesystem/FilesystemAppendLog.js';
import { Hold, dropLateRecords, runWithHold } from '../../services/run/jobs/fencing.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { abortCause } from '../../services/chat/abortCause.js';
import { childRunIdOf } from '../../services/delegation/childRunIds.js';
import { makeClient, sseResponse, MODELS } from './helpers/llmFixtures.js';
import { stalledWriter } from '../helpers/stalledWriter.js';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
const WRITE_TOOL = {
  id: 'e2e_counter_write',
  name: 'e2e_counter_write',
  description: 'Count a write',
  parameters: { type: 'object', properties: { key: { type: 'string' } } },
  sideEffect: 'write'
};

/** Whether a journal holds the call `call_1` without its result. */
function callWithoutResult(events) {
  const calls = events.filter(
    event => event.type === RUN_LOG_EVENTS.TOOL_CALL && event.data.callId === 'call_1'
  );
  const results = events.filter(
    event => event.type === RUN_LOG_EVENTS.TOOL_RESULT && event.data.callId === 'call_1'
  );
  return calls.length === 1 && results.length === 0;
}
const baseMessages = [{ role: 'user', content: 'Count one.' }];

let runs = 0;
const nextRunId = () => {
  runs += 1;
  return `chat-00000000-0000-4000-8000-${String(runs).padStart(12, '0')}`;
};

async function ledger(t, { baseDir: given } = {}) {
  const baseDir = given || (await fs.mkdtemp(path.join(os.tmpdir(), 'fenced-loop-')));
  if (!given) {
    t.after(() => fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  }
  const logs = new FilesystemAppendLog({ baseDir, flushIntervalMs: 60_000 });
  t.after(() => logs.stop());
  // A process-wide lock is enough here: the two holders of a case never take it at once.
  const locks = { withLock: async (_name, fn) => fn() };
  const runLog = new RunLog({ forceEnabled: true, store: new RunLedgerStore({ logs, locks }) });
  t.after(() => runLog.stop());
  const onDisk = async runId => {
    try {
      const text = await fs.readFile(logs.streamFilePath(`run:${runId}`), 'utf8');
      return text
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  };
  return { runLog, onDisk, baseDir };
}

function textTurn(content) {
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]'
  ];
}

function toolTurn(args, name = WRITE_TOOL.id) {
  return [
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          finish_reason: null
        }
      ]
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    '[DONE]'
  ];
}

function loopWith(turns, { runLog }) {
  const script = [...turns];
  const requests = [];
  const { client } = makeClient({
    maxRetries: 0,
    transport: async request => {
      requests.push(request);
      const next = script.shift();
      if (!next) throw new Error(`script exhausted after ${requests.length} calls`);
      return sseResponse(next);
    }
  });
  return { loop: new AgentLoop({ llmClient: client, runLog, logger: silentLogger }), requests };
}

/** A store whose highest epoch the test moves (a takeover by another process). */
function storeOf(initial = 1) {
  const state = { highest: initial, onCheck: null };
  return {
    state,
    async highestEpoch() {
      await state.onCheck?.();
      return state.highest;
    }
  };
}

const ofType = (events, type) => events.filter(event => event.type === type);

test('a write tool: the call is on disk with its epoch, then the holder is checked, then the tool runs', async t => {
  const { runLog, onDisk } = await ledger(t);
  const runId = nextRunId();
  const store = storeOf(1);
  const order = [];
  store.state.onCheck = async () => {
    const calls = ofType(await onDisk(runId), RUN_LOG_EVENTS.TOOL_CALL);
    order.push(`check (calls on disk: ${calls.length})`);
  };
  const hold = new Hold({ runId, epoch: 1, store });
  const { loop } = loopWith([toolTurn({ key: 'k' }), textTurn('Done.')], { runLog });
  const result = await runWithHold(hold, () =>
    loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [WRITE_TOOL],
      executeTool: async () => {
        order.push('tool');
        return { written: true };
      }
    })
  );
  assert.equal(result.status, 'completed');
  // One check before each model call, one between the flush and the tool.
  assert.deepEqual(order, [
    'check (calls on disk: 0)',
    'check (calls on disk: 1)',
    'tool',
    'check (calls on disk: 1)'
  ]);
  await runLog.flushRun(runId);
  const events = await onDisk(runId);
  assert.ok(events.length > 0);
  assert.ok(
    events.every(event => event.epoch === 1),
    'every record names the epoch of its holder'
  );
});

test('takeover between the flush and the check: the holder fails the check and runs nothing; the new holder stops at the unknown outcome', async t => {
  const { runLog, onDisk } = await ledger(t);
  const runId = nextRunId();
  const store = storeOf(1);
  let counter = 0;
  const hold = new Hold({ runId, epoch: 1, store });
  const { loop, requests } = loopWith([toolTurn({ key: 'k' }), textTurn('never')], { runLog });
  // The model returned the write call; the takeover lands before the check.
  store.state.onCheck = async () => {
    if (ofType(await onDisk(runId), RUN_LOG_EVENTS.TOOL_CALL).length > 0) store.state.highest = 2;
  };
  const result = await runWithHold(hold, () =>
    loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [WRITE_TOOL],
      executeTool: async () => {
        counter += 1;
        return { written: true };
      }
    })
  );
  assert.equal(result.status, 'aborted');
  assert.equal(counter, 0, 'the old holder ran nothing');
  assert.equal(requests.length, 1, 'and asked the model nothing further');
  assert.ok(hold.lost, 'it knows it was taken over');
  // The new holder resumes from the journal the old one flushed: the call has
  // no result and may have changed something, so it is not run.
  assert.ok(callWithoutResult(await onDisk(runId)));
});

test('stall before the flush: the new holder asks the model again and runs its call; the old holder flushes, fails the check and aborts; counter 1', async t => {
  // Two processes on one journal: the old holder (A) and the new one (B).
  const a = await ledger(t);
  const b = await ledger(t, { baseDir: a.baseDir });
  const runId = nextRunId();
  const store = storeOf(1);
  const writes = [];
  const holdA = new Hold({ runId, epoch: 1, store });
  const holdB = new Hold({ runId, epoch: 2, store });
  // A started the run, and its start is on disk.
  await runWithHold(holdA, () =>
    a.runLog.startRun({
      runId,
      kind: 'chat',
      principal: { id: 'ada', anonymous: false, mode: 'full' }
    })
  );
  await a.runLog.flushRun(runId);
  // A stands still before it writes the call the model returned.
  let releaseA;
  let reachedA;
  const stalled = new Promise(resolve => (reachedA = resolve));
  const flushA = a.runLog.flushRun.bind(a.runLog);
  a.runLog.flushRun = async id => {
    if (releaseA === undefined) {
      const gate = new Promise(resolve => (releaseA = resolve));
      reachedA();
      await gate;
    }
    return flushA(id);
  };
  const loopA = loopWith([toolTurn({ key: 'k' }), textTurn('never')], { runLog: a.runLog });
  const runningA = runWithHold(holdA, () =>
    loopA.loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [WRITE_TOOL],
      executeTool: async () => {
        writes.push(1);
        return { written: true };
      }
    })
  );
  await stalled;
  assert.equal(
    ofType(await a.onDisk(runId), RUN_LOG_EVENTS.TOOL_CALL).length,
    0,
    'the call is not on disk yet'
  );
  // B takes the run over: it continues from what is on disk, asks the model
  // again and runs the call.
  store.state.highest = 2;
  const adopted = await runWithHold(holdB, () =>
    b.runLog.resumeAfterRestart(runId, { attempt: 2, reason: 'takeover' })
  );
  assert.ok(adopted, 'B continues the journal');
  const loopB = loopWith([toolTurn({ key: 'k' }), textTurn('Done.')], { runLog: b.runLog });
  const resultB = await runWithHold(holdB, () =>
    loopB.loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [WRITE_TOOL],
      executeTool: async () => {
        writes.push(2);
        return { written: true };
      }
    })
  );
  assert.equal(resultB.status, 'completed');
  assert.deepEqual(writes, [2], 'the new holder ran its call');
  // A continues: it flushes its call, fails the check and runs nothing.
  releaseA();
  const resultA = await runningA;
  assert.equal(resultA.status, 'aborted');
  assert.ok(holdA.lost, 'A knows it was taken over');
  assert.deepEqual(writes, [2], 'the counter is 1');
  assert.equal(loopA.requests.length, 1, 'A asked the model nothing further');
  // A's call is on disk, late: a further resume leaves it out and finds B's
  // call with its result.
  await b.runLog.flushRun(runId);
  const all = await a.onDisk(runId);
  const lateCall = all.find(event => event.type === RUN_LOG_EVENTS.TOOL_CALL && event.epoch === 1);
  assert.ok(lateCall, 'the old holder flushed its call');
  const { events: kept, late } = dropLateRecords([...all].sort((x, y) => x.seq - y.seq));
  assert.ok(late.includes(lateCall), 'the late call is left out');
  assert.equal(ofType(kept, RUN_LOG_EVENTS.TOOL_CALL).filter(event => event.epoch === 1).length, 0);
  assert.equal(callWithoutResult(kept), false, "B's call has its result");
  assert.equal(ofType(kept, RUN_LOG_EVENTS.TOOL_RESULT).length, 1);
});

test('stall between the check and the tool, past the takeover: the tool runs once, late; the new holder stops at the unknown outcome; counter 1', async t => {
  const { runLog, onDisk } = await ledger(t);
  const runId = nextRunId();
  const store = storeOf(1);
  let counter = 0;
  const stall = stalledWriter({ at: 'tool.afterAssert' });
  const hold = new Hold({ runId, epoch: 1, store, pause: stall.pause });
  const { loop } = loopWith([toolTurn({ key: 'k' }), textTurn('Done.')], { runLog });
  const running = runWithHold(hold, () =>
    loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [WRITE_TOOL],
      executeTool: async () => {
        counter += 1;
        return { written: true };
      }
    })
  );
  await stall.reached;
  // Another process takes the run over and continues from what is on disk.
  store.state.highest = 2;
  const atTakeover = await onDisk(runId);
  const lastSeq = atTakeover.reduce((max, event) => Math.max(max, event.seq), 0);
  const marker = {
    seq: lastSeq + 1,
    ts: new Date().toISOString(),
    runId,
    type: RUN_LOG_EVENTS.RUN_RESUMED,
    data: { attempt: 2, reason: 'takeover' },
    epoch: 2
  };
  assert.ok(callWithoutResult([...atTakeover, marker]), 'the new holder calls no tool');
  // The old holder continues: its write lands once, late.
  stall.release();
  const result = await running;
  assert.equal(counter, 1);
  assert.equal(result.status, 'aborted', 'it stops at its next model call');
  await runLog.flushRun(runId);
  const all = await onDisk(runId);
  const late = all.filter(event => event.seq >= marker.seq);
  assert.ok(
    late.some(event => event.type === RUN_LOG_EVENTS.TOOL_RESULT && event.epoch === 1),
    'the old holder recorded its result after the takeover'
  );
  // A further resume ignores those late records: still the call without a result.
  const { events: kept, late: dropped } = dropLateRecords(
    [...all, marker].sort((a, b) => a.seq - b.seq)
  );
  assert.ok(callWithoutResult(kept));
  assert.ok(dropped.some(event => event.type === RUN_LOG_EVENTS.TOOL_RESULT));
});

test('taken over between two model calls: no second request is sent', async t => {
  const { runLog } = await ledger(t);
  const runId = nextRunId();
  const store = storeOf(1);
  let checks = 0;
  store.state.onCheck = async () => {
    checks += 1;
    if (checks === 2) store.state.highest = 2;
  };
  const hold = new Hold({ runId, epoch: 1, store });
  const READ_TOOL = { ...WRITE_TOOL, id: 'lookup', name: 'lookup', sideEffect: 'read' };
  const turn = toolTurn({ key: 'k' }).map(chunk =>
    typeof chunk === 'object' && chunk.choices?.[0]?.delta?.tool_calls
      ? {
          choices: [
            {
              ...chunk.choices[0],
              delta: {
                tool_calls: [
                  {
                    ...chunk.choices[0].delta.tool_calls[0],
                    function: { name: 'lookup', arguments: '{}' }
                  }
                ]
              }
            }
          ]
        }
      : chunk
  );
  const { loop, requests } = loopWith([turn, textTurn('never')], { runLog });
  const result = await runWithHold(hold, () =>
    loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [READ_TOOL],
      executeTool: async () => ({ found: true })
    })
  );
  assert.equal(result.status, 'aborted');
  assert.equal(requests.length, 1, 'the second model call was never sent');
  assert.equal(hold.staleCall, true, 'a model call was out since the last check that passed');
});

test('the end of a holder that was taken over stays in the journal as a late record and leaves the run summary alone', async t => {
  const { runLog, onDisk } = await ledger(t);
  const summaries = [];
  const hooks = [];
  runLog._store.recordRunEnd = summary => summaries.push(summary);
  t.after(runLog.onRunEnd(info => hooks.push(info)));
  const store = storeOf(1);
  // The new holder's end: it sets the summary (here, needs attention).
  const kept = nextRunId();
  await runWithHold(new Hold({ runId: kept, epoch: 1, store }), async () => {
    runLog.append(kept, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, { step: 0, content: 'x' });
    runLog.endRun(kept, {
      status: 'completed',
      attention: { code: 'UNKNOWN_OUTCOME', needs: [{ kind: 'call', callId: 'call_1' }] }
    });
  });
  assert.deepEqual(
    summaries.map(summary => [summary.runId, summary.attention?.code]),
    [[kept, 'UNKNOWN_OUTCOME']]
  );
  assert.equal(hooks.length, 1);
  // The old holder of another run learns at a check that it was taken over;
  // its end ('aborted', no attention) is journalled but changes no summary.
  const runId = nextRunId();
  const old = new Hold({ runId, epoch: 1, store });
  await runWithHold(old, async () => {
    runLog.append(runId, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, { step: 0, content: 'x' });
    store.state.highest = 2;
    await assert.rejects(old.check('model'));
    runLog.endRun(runId, { status: 'aborted', finishReason: 'aborted' });
  });
  assert.equal(summaries.length, 1, 'the summary was not touched');
  assert.equal(hooks.length, 1, 'no run-end hook ran');
  await runLog.flushRun(runId);
  const ends = ofType(await onDisk(runId), RUN_LOG_EVENTS.RUN_END);
  assert.deepEqual(
    ends.map(event => [event.epoch, event.data.status]),
    [[1, 'aborted']],
    'journalled with its epoch'
  );
});

/**
 * A (epoch 1) starts the run and writes its answer, then the store's highest
 * epoch becomes 2 and A ends its journal with `end` before B (epoch 2) adopts
 * the run. Returns what B's `resumeAfterRestart` adopted.
 */
async function endBeforeTakeover(t, end) {
  const a = await ledger(t);
  const b = await ledger(t, { baseDir: a.baseDir });
  const runId = nextRunId();
  const store = storeOf(1);
  const holdA = new Hold({ runId, epoch: 1, store });
  const holdB = new Hold({ runId, epoch: 2, store });
  await runWithHold(holdA, async () => {
    a.runLog.startRun({
      runId,
      kind: 'chat',
      principal: { id: 'ada', anonymous: false, mode: 'full' }
    });
    a.runLog.append(runId, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, { step: 0, content: 'Done.' });
    store.state.highest = 2;
    await end(holdA, a.runLog, runId);
  });
  await a.runLog.flushRun(runId);
  const adopted = await runWithHold(holdB, () =>
    b.runLog.resumeAfterRestart(runId, { attempt: 2, reason: 'takeover' })
  );
  await b.runLog.flushRun(runId);
  return { adopted, runId, onDisk: a.onDisk };
}

test('a hold that cannot be read at the tool check fails the run: the tool does not run, the call gets its result, no further model call', async t => {
  const { runLog, onDisk } = await ledger(t);
  const runId = nextRunId();
  let checks = 0;
  // The model check reads the listing; the three reads of the tool check fail.
  const store = {
    async highestEpoch() {
      checks += 1;
      if (checks >= 2 && checks <= 4) throw new Error('listing unavailable');
      return 1;
    }
  };
  const hold = new Hold({ runId, epoch: 1, store, retryMs: 0 });
  const writes = [];
  const { loop, requests } = loopWith([toolTurn({ key: 'k' }), textTurn('never')], { runLog });
  await runWithHold(hold, () =>
    runLog.startRun({
      runId,
      kind: 'chat',
      principal: { id: 'ada', anonymous: false, mode: 'full' }
    })
  );
  const result = await runWithHold(hold, () =>
    loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [WRITE_TOOL],
      executeTool: async () => {
        writes.push(1);
        return { written: true };
      }
    })
  );
  assert.equal(result.status, 'error');
  assert.equal(result.error?.code, 'HOLDER_UNKNOWN');
  assert.equal(requests.length, 1, 'the model was not asked again');
  assert.deepEqual(writes, [], 'the tool did not run');
  await runLog.flushRun(runId);
  const journal = await onDisk(runId);
  assert.equal(callWithoutResult(journal), false, 'the call has its result');
  const [toolResult] = ofType(journal, RUN_LOG_EVENTS.TOOL_RESULT);
  assert.equal(toolResult.data.error?.code, 'NOT_RUN');
});

test('a delegate call not run because the hold cannot be read ends its sub-agent row as failed', async t => {
  const { runLog, onDisk } = await ledger(t);
  const runId = nextRunId();
  let checks = 0;
  const store = {
    async highestEpoch() {
      checks += 1;
      if (checks >= 2 && checks <= 4) throw new Error('listing unavailable');
      return 1;
    }
  };
  const hold = new Hold({ runId, epoch: 1, store, retryMs: 0 });
  const delegateTool = {
    id: 'delegate',
    name: 'delegate',
    _shipped: true,
    description: 'delegate',
    parameters: { type: 'object', properties: { task: { type: 'string' } } }
  };
  const task = 'Find the open claims';
  const { loop } = loopWith([toolTurn({ task }, 'delegate'), textTurn('never')], { runLog });
  await runWithHold(hold, () =>
    runLog.startRun({
      runId,
      kind: 'chat',
      principal: { id: 'ada', anonymous: false, mode: 'full' }
    })
  );
  const result = await runWithHold(hold, () =>
    loop.run({
      runId,
      kind: 'chat',
      model: MODELS.openai,
      messages: baseMessages,
      tools: [delegateTool],
      executeTool: async () => 'report'
    })
  );
  assert.equal(result.error?.code, 'HOLDER_UNKNOWN');
  await runLog.flushRun(runId);
  const journal = await onDisk(runId);
  const [toolCall] = ofType(journal, RUN_LOG_EVENTS.TOOL_CALL);
  const [toolResult] = ofType(journal, RUN_LOG_EVENTS.TOOL_RESULT);
  const childRunId = childRunIdOf(runId, 'call_1');
  assert.deepEqual(toolCall.data.child, { runId: childRunId, title: task, state: 'running' });
  assert.equal(toolResult.data.error?.code, 'NOT_RUN');
  assert.deepEqual(toolResult.data.child, {
    runId: childRunId,
    title: task,
    state: 'failed',
    reason: 'error'
  });
});

test('a child run that ends after its parent holder was taken over still sets its summary', async t => {
  const { runLog } = await ledger(t);
  const summaries = [];
  const hooks = [];
  runLog._store.recordRunEnd = summary => summaries.push(summary.runId);
  t.after(runLog.onRunEnd(info => hooks.push(info.runId)));
  const store = storeOf(1);
  const parent = nextRunId();
  const child = nextRunId();
  const hold = new Hold({ runId: parent, epoch: 1, store });
  await runWithHold(hold, async () => {
    await runLog.startRun({
      runId: parent,
      kind: 'chat',
      principal: { id: 'ada', anonymous: false, mode: 'full' }
    });
    await runLog.startRun({
      runId: child,
      kind: 'utility',
      parentRunId: parent,
      principal: { id: 'ada', anonymous: false, mode: 'full' }
    });
    store.state.highest = 2;
    await assert.rejects(hold.check('model'));
    runLog.endRun(child, { status: 'aborted', finishReason: 'aborted' });
    runLog.endRun(parent, { status: 'aborted', finishReason: 'aborted' });
  });
  assert.deepEqual(summaries, [child], "the child's summary ends, the parent's late end does not");
  assert.deepEqual(hooks, [child], "the child's run-end hook ran, the parent's did not");
});

test("the old holder's lease_lost abort, written before the new holder adopts the run, does not end the takeover", async t => {
  const {
    adopted,
    runId: id,
    onDisk
  } = await endBeforeTakeover(t, async (hold, runLog, runId) => {
    await assert.rejects(hold.check('runEnd'));
    runLog.endRun(runId, {
      status: 'aborted',
      finishReason: 'aborted',
      cause: abortCause('lease_lost')
    });
  });
  assert.ok(adopted, 'B continues the journal');
  assert.ok(!adopted.ended, 'the takeover goes on');
  assert.equal(ofType(adopted.events, RUN_LOG_EVENTS.RUN_END).length, 0, 'the abort is late');
  // Once B's marker is on disk, every reader leaves the abort out as well.
  const all = (await onDisk(id)).sort((x, y) => x.seq - y.seq);
  const { events: kept, late } = dropLateRecords(all);
  assert.equal(ofType(kept, RUN_LOG_EVENTS.RUN_END).length, 0);
  assert.deepEqual(
    late.map(event => [event.type, event.epoch]),
    [[RUN_LOG_EVENTS.RUN_END, 1]]
  );
});

test("the old holder's error end, written after it learned of the takeover and before the new holder adopts the run, does not end the takeover", async t => {
  const {
    adopted,
    runId: id,
    onDisk
  } = await endBeforeTakeover(t, async (hold, runLog, runId) => {
    // The model stream failed during the stall; the holder learns of the
    // takeover at the end's check and still writes the outcome it had.
    await assert.rejects(hold.check('runEnd'));
    runLog.endRun(runId, {
      status: 'error',
      finishReason: 'error',
      error: { code: 'MODEL_ERROR', message: 'The stream broke off.' }
    });
  });
  assert.ok(adopted, 'B continues the journal');
  assert.ok(!adopted.ended, 'the takeover goes on');
  assert.equal(ofType(adopted.events, RUN_LOG_EVENTS.RUN_END).length, 0, 'the end is late');
  const all = (await onDisk(id)).sort((x, y) => x.seq - y.seq);
  const end = ofType(all, RUN_LOG_EVENTS.RUN_END)[0];
  assert.equal(end.holdLost, true, 'the record says its holder knew of the loss');
  const { events: kept, late } = dropLateRecords(all);
  assert.equal(ofType(kept, RUN_LOG_EVENTS.RUN_END).length, 0);
  assert.deepEqual(
    late.map(event => [event.type, event.epoch]),
    [[RUN_LOG_EVENTS.RUN_END, 1]]
  );
});

test('a completed end of the old holder, written before the new holder adopts the run, still ends it', async t => {
  const { adopted } = await endBeforeTakeover(t, async (_hold, runLog, runId) => {
    runLog.endRun(runId, {
      status: 'completed',
      finishReason: 'stop',
      answer: { content: 'Done.' }
    });
  });
  assert.equal(adopted.ended, true, 'the answer is stored, not asked for again');
  assert.equal(ofType(adopted.events, RUN_LOG_EVENTS.RUN_END).length, 1);
});
