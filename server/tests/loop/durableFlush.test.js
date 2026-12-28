// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The flush rule (docs/run-ledger.md#the-flush-rule) and the one resume shape
 * of the loop:
 *
 * - `RunLog.flushRun` writes one run's events and leaves the other runs'
 *   events buffered (the append log's `flushStream`, the appender's
 *   `flushFile`);
 * - the loop writes a call that may change something to disk before it runs,
 *   and its result once it is recorded; a trusted read keeps the batching;
 *   the call an approval allowed is on disk before it runs, whatever its tool;
 * - a tool gets `<runId>:<callId>` as its idempotency key;
 * - `resume: { messages, pendingCalls: [{ call, disposition, result? }] }`,
 *   and the two older shapes the legacy workflow path still hands in.
 *
 * The append log here batches for a minute, so whatever is on disk while a
 * tool runs was put there by a flush the loop asked for.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentLoop, mustRecordBeforeRun } from '../../services/loop/AgentLoop.js';
import { RunLog } from '../../services/loop/RunLog.js';
import { RunLedgerStore } from '../../services/loop/runLedgerStore.js';
import { readResume, callToRun, callWithResult } from '../../services/loop/loopResume.js';
import { loopResumeSchema } from '../../services/loop/contracts/loop.js';
import { FilesystemAppendLog } from '../../storage/providers/filesystem/FilesystemAppendLog.js';
import { createJsonlAppender } from '../../utils/jsonlAppender.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { makeClient, sseResponse, MODELS } from './helpers/llmFixtures.js';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
const RUN_ID = 'chat-00000000-0000-4000-8000-0000000000f1';
const OTHER_RUN_ID = 'chat-00000000-0000-4000-8000-0000000000f2';

/** A tool that changes something, and one that only reads (declared, so trusted). */
const WRITE_TOOL = {
  id: 'close_ticket',
  name: 'close_ticket',
  description: 'Close a ticket',
  parameters: { type: 'object', properties: { key: { type: 'string' } } },
  sideEffect: 'write'
};
const READ_TOOL = {
  id: 'lookup_ticket',
  name: 'lookup_ticket',
  description: 'Read a ticket',
  parameters: { type: 'object', properties: { key: { type: 'string' } } },
  sideEffect: 'read'
};

async function scratch(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/** A ledger over its own append log, which writes only when asked to (or after a minute). */
async function ledger(t) {
  const baseDir = await scratch(t, 'durable-flush-');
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
  return { runLog, logs, onDisk };
}

function textTurn(content) {
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]'
  ];
}

function toolTurn(name, args, id = 'call_1') {
  return [
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id,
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

function loopWith(turns, { runLog, onRequest, logger = silentLogger } = {}) {
  const script = [...turns];
  const requests = [];
  const { client } = makeClient({
    maxRetries: 0,
    transport: async request => {
      requests.push(request);
      if (onRequest) await onRequest(request, requests.length);
      const next = script.shift();
      if (!next) throw new Error(`script exhausted after ${requests.length} calls`);
      return sseResponse(next);
    }
  });
  return { loop: new AgentLoop({ llmClient: client, runLog, logger }), requests };
}

const ofType = (events, type) => events.filter(event => event.type === type);
const baseMessages = [{ role: 'user', content: 'Close ACME-1.' }];

// ── the appender, the append log and the ledger ──────────────────────────────

test('the appender writes the entries of one file and keeps the others buffered', async t => {
  const dir = await scratch(t, 'appender-flush-file-');
  const fileOf = entry => path.join(dir, `${entry.stream}.jsonl`);
  const appender = createJsonlAppender({ getFilePath: fileOf, flushIntervalMs: 60_000 });
  t.after(() => appender.stop());
  appender.append({ stream: 'a', n: 1 });
  appender.append({ stream: 'b', n: 2 });
  appender.append({ stream: 'a', n: 3 });

  assert.equal(await appender.flushFile(path.join(dir, 'a.jsonl')), 2);
  const a = (await fs.readFile(path.join(dir, 'a.jsonl'), 'utf8')).trim().split('\n');
  assert.deepEqual(
    a.map(line => JSON.parse(line).n),
    [1, 3]
  );
  await assert.rejects(fs.stat(path.join(dir, 'b.jsonl')), { code: 'ENOENT' });
  assert.equal(appender.queueLength(), 1, 'the other file waits for its batch');
  assert.equal(await appender.flushFile(path.join(dir, 'a.jsonl')), 0, 'nothing left for a');
});

test('a failed write of one file keeps its entries buffered and says so', async t => {
  const dir = await scratch(t, 'appender-flush-fail-');
  // A directory where the file would be: the append fails.
  await fs.mkdir(path.join(dir, 'a.jsonl'));
  const appender = createJsonlAppender({
    getFilePath: entry => path.join(dir, `${entry.stream}.jsonl`),
    flushIntervalMs: 60_000
  });
  t.after(() => appender.stop());
  appender.append({ stream: 'a', n: 1 });
  appender.append({ stream: 'b', n: 2 });
  await assert.rejects(appender.flushFile(path.join(dir, 'a.jsonl')));
  assert.equal(appender.queueLength(), 2, 'nothing was dropped');
});

/**
 * Record what `fs.open` hands out and which of those handles were fsynced:
 * `[{ path, flags, synced }]`, in the order they were opened.
 */
function recordSyncs(t) {
  const opened = [];
  const original = fs.open;
  t.mock.method(fs, 'open', async (file, flags, ...rest) => {
    const handle = await original(file, flags, ...rest);
    const record = { path: String(file), flags, synced: false };
    opened.push(record);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await sync();
      record.synced = true;
    };
    return handle;
  });
  return opened;
}

test('the appender fsyncs the file it flushed, and the directories of a new one', async t => {
  const dir = await scratch(t, 'appender-flush-sync-');
  const nested = path.join(dir, 'runs', '2026-11-30');
  const file = path.join(nested, 'a.jsonl');
  const appender = createJsonlAppender({
    getFilePath: entry => path.join(nested, `${entry.stream}.jsonl`),
    flushIntervalMs: 60_000
  });
  t.after(() => appender.stop());
  const opened = recordSyncs(t);

  appender.append({ stream: 'a', n: 1 });
  assert.equal(await appender.flushFile(file), 1);
  const synced = opened.filter(entry => entry.synced).map(entry => entry.path);
  assert.ok(synced.includes(file), 'the file is on stable storage, not only in the page cache');
  // The new file's entry, and the entries of the two directories mkdir created.
  for (const directory of [nested, path.join(dir, 'runs'), dir]) {
    assert.ok(synced.includes(directory), `the entry in ${directory} is synced`);
  }

  // An existing file: the file again, no directory.
  opened.length = 0;
  appender.append({ stream: 'a', n: 2 });
  assert.equal(await appender.flushFile(file), 1);
  assert.deepEqual(
    opened.filter(entry => entry.synced).map(entry => entry.path),
    [file]
  );
});

test('a failed fsync rejects without re-buffering what was appended', async t => {
  const dir = await scratch(t, 'appender-flush-sync-fail-');
  const file = path.join(dir, 'a.jsonl');
  const appender = createJsonlAppender({
    getFilePath: entry => path.join(dir, `${entry.stream}.jsonl`),
    flushIntervalMs: 60_000
  });
  t.after(() => appender.stop());
  const original = fs.open;
  const failing = t.mock.method(fs, 'open', async (...args) => {
    const handle = await original(...args);
    handle.sync = async () => {
      throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    };
    return handle;
  });
  appender.append({ stream: 'a', n: 1 });
  await assert.rejects(appender.flushFile(file), { code: 'EIO' }, 'the caller is told');
  assert.equal(appender.queueLength(), 0, 'the line is in the file: not buffered again');
  failing.mock.restore();

  await appender.flush();
  const lines = (await fs.readFile(file, 'utf8')).split('\n').filter(Boolean);
  assert.deepEqual(
    lines.map(line => JSON.parse(line)),
    [{ stream: 'a', n: 1 }],
    'written once, not again by the next drain'
  );
});

test('a file that cannot be opened keeps the entries buffered', async t => {
  const dir = await scratch(t, 'appender-flush-open-fail-');
  const file = path.join(dir, 'a.jsonl');
  const appender = createJsonlAppender({
    getFilePath: entry => path.join(dir, `${entry.stream}.jsonl`),
    flushIntervalMs: 60_000
  });
  t.after(() => appender.stop());
  const original = fs.open;
  t.mock.method(fs, 'open', async (file, flags, ...rest) => {
    if (flags === 'a')
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return original(file, flags, ...rest);
  });
  appender.append({ stream: 'a', n: 1 });
  await assert.rejects(appender.flushFile(file), { code: 'EACCES' });
  assert.equal(appender.queueLength(), 1, 'not reported as written');
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});

test('the appender fsyncs a file a batched drain queued before it wrote without a sync', async t => {
  const dir = await scratch(t, 'appender-flush-drained-');
  const nested = path.join(dir, 'runs');
  const file = path.join(nested, 'a.jsonl');
  const appender = createJsonlAppender({
    getFilePath: entry => path.join(nested, `${entry.stream}.jsonl`),
    flushIntervalMs: 60_000
  });
  t.after(() => appender.stop());
  const opened = recordSyncs(t);
  // The lock is busy (another run's flush, a read barrier, the sweep).
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const busy = appender.withWriteLock(() => gate);
  // The batched drain queues first, then the run appends its call and flushes.
  const draining = appender.flush();
  appender.append({ stream: 'a', type: 'tool/call' });
  const flushing = appender.flushFile(file);
  release();
  await busy;
  assert.equal(await draining, 1, 'the drain took the entry');
  assert.equal(await flushing, 0, 'nothing was left buffered for the file');

  const synced = opened.filter(entry => entry.synced).map(entry => entry.path);
  assert.ok(synced.includes(file), 'the file the drain wrote is on stable storage');
  for (const directory of [nested, dir]) {
    assert.ok(synced.includes(directory), `the entry in ${directory} is synced`);
  }
  // Synced once: a later flush of the file with nothing new does not sync again.
  opened.length = 0;
  assert.equal(await appender.flushFile(file), 0);
  assert.deepEqual(opened, []);
});

test('the appender waits for a drain in flight that holds entries of the file', async t => {
  const dir = await scratch(t, 'appender-flush-in-flight-');
  const file = path.join(dir, 'a.jsonl');
  const appender = createJsonlAppender({
    getFilePath: entry => path.join(dir, `${entry.stream}.jsonl`),
    flushIntervalMs: 60_000
  });
  t.after(() => appender.stop());
  // The batched drain stops inside its write until the test lets it go.
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  let started;
  const inFlight = new Promise(resolve => {
    started = resolve;
  });
  const original = fs.appendFile;
  t.mock.method(fs, 'appendFile', async (...args) => {
    started();
    await gate;
    return original(...args);
  });

  appender.append({ stream: 'a', n: 1 });
  appender.append({ stream: 'a', n: 2 });
  const draining = appender.flush();
  await inFlight;
  assert.equal(appender.queueLength(), 0, 'the drain holds the entries, the queue does not');

  const flushing = appender.flushFile(file);
  setImmediate(release);
  await flushing;
  // When flushFile resolves, the entries the drain held are in the file.
  const lines = (await fs.readFile(file, 'utf8')).trim().split('\n');
  assert.deepEqual(
    lines.map(line => JSON.parse(line).n),
    [1, 2]
  );
  assert.equal(await draining, 2);
});

test('RunLog.flushRun writes one run and leaves the other runs batched', async t => {
  const { runLog, onDisk } = await ledger(t);
  runLog.append(RUN_ID, RUN_LOG_EVENTS.SEGMENT_START, { segment: 's1', purpose: 'agent-step' });
  runLog.append(OTHER_RUN_ID, RUN_LOG_EVENTS.SEGMENT_START, {
    segment: 's2',
    purpose: 'agent-step'
  });
  assert.deepEqual(await onDisk(RUN_ID), [], 'batched until asked');

  assert.equal(await runLog.flushRun(RUN_ID), true);
  assert.deepEqual(
    (await onDisk(RUN_ID)).map(event => event.type),
    [RUN_LOG_EVENTS.SEGMENT_START]
  );
  assert.deepEqual(await onDisk(OTHER_RUN_ID), [], 'the other run keeps its batch');
});

test('RunLog.flushRun persists nothing with the ledger off or for an id it does not address', async () => {
  const off = new RunLog({ forceEnabled: false });
  assert.equal(await off.flushRun(RUN_ID), false);
  const on = new RunLog({
    forceEnabled: true,
    store: {
      flushRun: () => assert.fail('nothing to flush for an invalid id'),
      flush: async () => {}
    }
  });
  assert.equal(await on.flushRun('not a run id'), false);
  await off.stop();
  await on.stop();
});

// ── the loop ─────────────────────────────────────────────────────────────────

test('a call that may change something is on disk before it runs, and its result after', async t => {
  const { runLog, onDisk } = await ledger(t);
  let duringCall = null;
  let atNextModelCall = null;
  const { loop } = loopWith([toolTurn('close_ticket', { key: 'ACME-1' }), textTurn('Closed.')], {
    runLog,
    onRequest: async (_request, n) => {
      if (n === 2) atNextModelCall = await onDisk(RUN_ID);
    }
  });
  const keys = [];
  const result = await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: baseMessages,
    tools: [WRITE_TOOL],
    executeTool: async (call, { idempotencyKey }) => {
      keys.push(idempotencyKey);
      duringCall = await onDisk(RUN_ID);
      return { closed: true };
    }
  });
  assert.equal(result.status, 'completed');

  const calls = ofType(duringCall, RUN_LOG_EVENTS.TOOL_CALL);
  assert.equal(calls.length, 1, 'the ledger on disk holds the call while it runs');
  assert.equal(calls[0].data.callId, 'call_1');
  assert.deepEqual(calls[0].data.args, { key: 'ACME-1' });
  assert.equal(ofType(duringCall, RUN_LOG_EVENTS.TOOL_RESULT).length, 0);
  // Everything before the call is on disk with it, in order.
  assert.deepEqual(
    duringCall.map(event => event.seq),
    duringCall.map((_event, i) => i + 1)
  );
  assert.equal(
    ofType(atNextModelCall, RUN_LOG_EVENTS.TOOL_RESULT).length,
    1,
    'the outcome is on disk before the model goes on'
  );
  assert.deepEqual(keys, [`${RUN_ID}:call_1`], 'the idempotency key is <runId>:<callId>');
});

test('two calls with the same id do not share an idempotency key', async t => {
  const { runLog } = await ledger(t);
  // Some models count their calls from the start in every answer.
  const turns = ['ACME-1', 'ACME-2'].map(key => toolTurn('close_ticket', { key }, 'call_0'));
  const { loop } = loopWith([...turns, textTurn('Closed.')], { runLog });
  const keys = [];
  await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: baseMessages,
    tools: [WRITE_TOOL],
    executeTool: async (_call, { idempotencyKey }) => {
      keys.push(idempotencyKey);
      return { closed: true };
    }
  });
  assert.deepEqual(keys, [`${RUN_ID}:call_0`, `${RUN_ID}:call_0#1`]);
});

test('a trusted read keeps the batching: nothing is written for it', async t => {
  const { runLog, onDisk } = await ledger(t);
  let duringCall = null;
  const { loop } = loopWith([toolTurn('lookup_ticket', { key: 'ACME-1' }), textTurn('Open.')], {
    runLog
  });
  await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: baseMessages,
    tools: [READ_TOOL],
    executeTool: async () => {
      duringCall = await onDisk(RUN_ID);
      return { status: 'open' };
    }
  });
  assert.deepEqual(duringCall, []);
});

test('which calls are written before they run', () => {
  assert.equal(mustRecordBeforeRun(WRITE_TOOL), true);
  assert.equal(mustRecordBeforeRun({ id: 'x', name: 'x' }), true, 'a tool that declares nothing');
  assert.equal(
    mustRecordBeforeRun({ id: 'mcp__x', _mcp: { annotations: { readOnlyHint: true } } }),
    true,
    'an MCP annotation is not trusted'
  );
  assert.equal(mustRecordBeforeRun(READ_TOOL), false);
  assert.equal(mustRecordBeforeRun(READ_TOOL, { resumed: true }), true, 'an approved call');
  assert.equal(
    mustRecordBeforeRun({ id: 'r', isCompactionRecall: true }, { resumed: true }),
    false
  );
  assert.equal(mustRecordBeforeRun({ id: 's', isToolSearch: true }), false);
  assert.equal(mustRecordBeforeRun(null, { resumed: true }), false, 'nothing runs');
});

test('a ledger that cannot be written is logged and the call still runs', async () => {
  const warnings = [];
  const runLog = new RunLog({ forceEnabled: false });
  runLog.flushRun = async () => {
    throw new Error('disk full');
  };
  const logger = { ...silentLogger, warn: (message, meta) => warnings.push({ message, meta }) };
  const { loop } = loopWith([toolTurn('close_ticket', { key: 'ACME-1' }), textTurn('Closed.')], {
    runLog,
    logger
  });
  let ran = 0;
  const result = await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: baseMessages,
    tools: [WRITE_TOOL],
    executeTool: async () => {
      ran += 1;
      return { closed: true };
    }
  });
  await runLog.stop();
  assert.equal(result.status, 'completed');
  assert.equal(ran, 1);
  assert.deepEqual(
    warnings.map(w => w.message),
    [
      'The run ledger could not be written before the call',
      'The run ledger could not be written after the call'
    ]
  );
  assert.equal(warnings[0].meta.toolId, 'close_ticket');
});

// ── the resume shape ─────────────────────────────────────────────────────────

const pausedStep = (name, args) => [
  { role: 'user', content: 'Close ACME-1.' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      { id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }
    ]
  },
  {
    role: 'tool',
    tool_call_id: 'call_1',
    name,
    content: JSON.stringify({ status: 'awaiting_approval' })
  }
];

test('resume: a call to run runs once with its arguments and takes the placeholder', async t => {
  const { runLog, onDisk } = await ledger(t);
  let duringCall = null;
  const { loop, requests } = loopWith([textTurn('Closed.')], { runLog });
  const ran = [];
  const messages = pausedStep('lookup_ticket', { key: 'FROM-THE-MODEL' });
  const result = await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    // The request's own messages are not the transcript of a resume that names one.
    messages: [{ role: 'user', content: 'ignored' }],
    resume: {
      messages,
      pendingCalls: [callToRun({ id: 'call_1', name: 'lookup_ticket', args: { key: 'ACME-1' } })]
    },
    tools: [READ_TOOL],
    executeTool: async (call, { args }) => {
      ran.push(args);
      duringCall = await onDisk(RUN_ID);
      return { status: 'open' };
    }
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(ran, [{ key: 'ACME-1' }], 'run once, with the arguments of the resume');
  // Approval consumed: the call is on disk before it runs, also for a read.
  const recorded = ofType(duringCall, RUN_LOG_EVENTS.TOOL_CALL);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].data.step, 0);
  assert.equal(recorded[0].data.callId, 'call_1');

  const sent = requests[0].body.messages;
  assert.equal(sent[0].content, 'Close ACME-1.');
  const toolMessage = sent.find(m => m.role === 'tool');
  assert.deepEqual(JSON.parse(toolMessage.content), { status: 'open' });
  assert.equal(messages[2].content, JSON.stringify({ status: 'awaiting_approval' }), 'not mutated');
});

test('resume: a call with a result runs nothing; the result takes the placeholder', async t => {
  const { runLog } = await ledger(t);
  const { loop, requests } = loopWith([textTurn('Understood.')], { runLog });
  let ran = 0;
  const refusal = { error: true, code: 'USER_REJECTED', message: 'The user rejected it.' };
  await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: pausedStep('close_ticket', { key: 'ACME-1' }),
    resume: {
      pendingCalls: [callWithResult({ id: 'call_1', name: 'close_ticket' }, refusal)]
    },
    tools: [WRITE_TOOL],
    executeTool: async () => {
      ran += 1;
    }
  });
  assert.equal(ran, 0);
  const tools = requests[0].body.messages.filter(m => m.role === 'tool');
  assert.equal(tools.length, 1, 'in place of the placeholder');
  assert.deepEqual(JSON.parse(tools[0].content), refusal);
});

test('resume: a call with a result and no placeholder gets one tool message after its call', async t => {
  const { runLog } = await ledger(t);
  const { loop, requests } = loopWith([textTurn('Understood.')], { runLog });
  let ran = 0;
  const refusal = { error: true, code: 'USER_REJECTED', message: 'The user rejected it.' };
  // A stored transcript without the placeholder: it ends with the model's call.
  const messages = pausedStep('close_ticket', { key: 'ACME-1' }).slice(0, 2);
  await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages,
    resume: {
      pendingCalls: [callWithResult({ id: 'call_1', name: 'close_ticket' }, refusal)]
    },
    tools: [WRITE_TOOL],
    executeTool: async () => {
      ran += 1;
    }
  });
  assert.equal(ran, 0);
  const sent = requests[0].body.messages;
  const tools = sent.filter(m => m.role === 'tool');
  assert.equal(tools.length, 1, 'exactly one answer to the call');
  assert.equal(tools[0].tool_call_id, 'call_1');
  assert.equal(tools[0].name, 'close_ticket');
  assert.deepEqual(JSON.parse(tools[0].content), refusal);
  const assistant = sent.findIndex(m => m.role === 'assistant' && m.tool_calls?.length);
  assert.equal(sent.indexOf(tools[0]), assistant + 1, 'right after the call it answers');
  assert.equal(messages.length, 2, "the caller's transcript is not mutated");
});

test('resume: the shapes of the legacy workflow path still run their calls', async t => {
  for (const [label, resume] of [
    [
      'one approved call',
      {
        toolCall: {
          id: 'call_1',
          type: 'function',
          function: { name: 'close_ticket', arguments: '{"key":"ACME-1"}' }
        },
        args: { key: 'ACME-1' }
      }
    ],
    [
      'the calls of a connect',
      {
        toolCalls: [
          {
            toolCall: {
              id: 'call_1',
              type: 'function',
              function: { name: 'close_ticket', arguments: '{"key":"ACME-1"}' }
            },
            args: { key: 'ACME-1' }
          }
        ]
      }
    ]
  ]) {
    const { runLog } = await ledger(t);
    const { loop, requests } = loopWith([textTurn('Closed.')], { runLog });
    const ran = [];
    await loop.run({
      runId: RUN_ID,
      kind: 'chat',
      model: MODELS.openai,
      messages: pausedStep('close_ticket', { key: 'ACME-1' }),
      resume,
      tools: [WRITE_TOOL],
      executeTool: async (_call, { args }) => {
        ran.push(args);
        return { closed: true };
      }
    });
    assert.deepEqual(ran, [{ key: 'ACME-1' }], label);
    const toolMessage = requests[0].body.messages.find(m => m.role === 'tool');
    assert.deepEqual(JSON.parse(toolMessage.content), { closed: true }, label);
  }
});

test('readResume reads every shape into one, and leaves out what it cannot place', () => {
  const call = {
    id: 'c1',
    type: 'function',
    function: { name: 'close_ticket', arguments: '{"key":"A"}' }
  };
  assert.deepEqual(readResume(null), { messages: null, pendingCalls: [] });
  assert.deepEqual(readResume({ toolCall: call, args: { key: 'B' } }), {
    messages: null,
    pendingCalls: [{ call, disposition: 'run', args: { key: 'B' } }]
  });
  assert.deepEqual(readResume({ toolCalls: [{ toolCall: call }] }).pendingCalls, [
    { call, disposition: 'run', args: {} }
  ]);
  const messages = [{ role: 'user', content: 'x' }];
  assert.deepEqual(
    readResume({
      messages,
      pendingCalls: [
        { call, disposition: 'run' },
        { call, disposition: 'result', result: 'done' },
        { call, disposition: 'stop' },
        { call: { id: 'c2' }, disposition: 'run' },
        { call: { ...call, function: { name: 'x', arguments: 'not json' } }, disposition: 'run' }
      ]
    }),
    {
      messages,
      pendingCalls: [
        { call, disposition: 'run', args: { key: 'A' } },
        { call, disposition: 'result', args: { key: 'A' }, result: 'done' },
        {
          call: { ...call, function: { name: 'x', arguments: 'not json' } },
          disposition: 'run',
          args: {}
        }
      ]
    }
  );
});

test('the pending calls the hosts build fit the contract of the loop request', () => {
  const parsed = loopResumeSchema.parse({
    messages: [],
    pendingCalls: [
      callToRun({ id: 'c1', name: 'close_ticket', args: { key: 'A' } }),
      callWithResult({ id: 'c2', name: 'close_ticket' }, { error: true })
    ]
  });
  assert.equal(parsed.pendingCalls.length, 2);
  assert.equal(parsed.pendingCalls[0].call.function.arguments, '{"key":"A"}');
  assert.equal(parsed.pendingCalls[1].disposition, 'result');
  assert.equal(
    loopResumeSchema.safeParse({ pendingCalls: [{ call: { id: 'x' }, disposition: 'run' }] })
      .success,
    false
  );
});
