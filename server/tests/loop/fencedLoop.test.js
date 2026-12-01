// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The chokepoints of the loop for a run of a job (`run/jobs/fencing.js`): the
 * loop runs in the async context of a hold, as the executor runs a host, and
 * the hold's store says which epoch is the highest one.
 *
 * - The order at a tool that may change something: the call is on disk with
 *   its epoch, then the holder is checked, then the tool runs.
 * - Stall before the flush: the holder was taken over meanwhile; it flushes,
 *   fails the check and runs nothing (the counter stays 0).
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

async function ledger(t) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fenced-loop-'));
  t.after(() => fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const logs = new FilesystemAppendLog({ baseDir, flushIntervalMs: 60_000 });
  t.after(() => logs.stop());
  const runLog = new RunLog({ forceEnabled: true, store: new RunLedgerStore({ logs }) });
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
  return { runLog, onDisk };
}

function textTurn(content) {
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]'
  ];
}

function toolTurn(args) {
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
                function: { name: WRITE_TOOL.id, arguments: JSON.stringify(args) }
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

test('stall before the flush: taken over meanwhile, the holder flushes, fails the check and runs nothing; the new holder stops at the unknown outcome', async t => {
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
