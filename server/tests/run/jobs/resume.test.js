// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Continuing a run after a restart (`services/run/jobs/resume.js`).
 *
 * The journals here are written by the real loop (`AgentLoop` with the real
 * `LLMClient` and a `RunLog` over its own append log) and stopped where a
 * process would die: what is on disk at that moment is what the next process
 * reads. The table (`planResume`):
 *
 * | Where the process died | The plan | The second loop |
 * |---|---|---|
 * | mid model stream | the transcript of that call, no call | the model is asked again with the same messages |
 * | result stored | the model's answer and the recorded result | nothing runs again |
 * | read-only call started, no result | the call runs again | the tool runs once more |
 * | write started, no result | stop, `UNKNOWN_OUTCOME`, the call named | (nothing runs) |
 * | write not started yet | the call runs | the tool runs once |
 * | a tool named `app__…` started, no result | judged by the tool the run offered, not by its name | |
 *
 * "Run again" (`planRunAgain`): the write runs once more under a new call id
 * with the transcript it had; refused for a call that has a result, an id the
 * journal does not name, a changed transcript, and a second write of the same
 * answer that has no result either.
 *
 * Plus: documents and pictures kept as references come back from the files
 * (a stub, and a real chat file repository with the files of a turn) and the
 * hash recorded for them (`contentHash`) holds; a deleted or changed file ends
 * the run as interrupted (`RESUME_FILE_MISSING`); a transcript that does not
 * hash to the recorded value ends it (`RESUME_TRANSCRIPT_CHANGED`), with an
 * upload too; text that only looks like a reference is left as it is; a
 * journal that ended is not continued; and the pickup verdict (resumable,
 * format, attempts, age, a release by the holder or the sweep's fence).
 */
import test, { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentLoop } from '../../../services/loop/AgentLoop.js';
import { RunLog, hashPayload } from '../../../services/loop/RunLog.js';
import { RunLedgerStore } from '../../../services/loop/runLedgerStore.js';
import { ledgerMessages } from '../../../services/loop/ledgerMessages.js';
import { FilesystemAppendLog } from '../../../storage/providers/filesystem/FilesystemAppendLog.js';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import { documentBlock, renderUserMessage } from '../../../../shared/promptContext.js';
import { FilesystemStorageProvider } from '../../../storage/index.js';
import { ChatFileRepository } from '../../../services/chatFiles/ChatFileRepository.js';
import { prepareTurnFiles } from '../../../services/chatFiles/ChatFileService.js';
import {
  RESUME_CODES,
  RUN_AGAIN_CODES,
  chatFileLookup,
  pickupAttemptOf,
  pickupVerdict,
  planResume,
  planRunAgain,
  readJournal,
  rehydrateMessages
} from '../../../services/run/jobs/resume.js';
import { JOB_FORMAT_VERSION } from '../../../services/run/jobs/JobStore.js';
import { makeClient, sseResponse, MODELS } from '../../loop/helpers/llmFixtures.js';
import { approvalSeam } from '../../../services/loop/seams/approvalSeam.js';
import { chatApprovalOptions } from '../../../services/chat/chatSeams.js';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
const RUN_ID = 'chat-00000000-0000-4000-8000-0000000000e1';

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
const TOOLS = [WRITE_TOOL, READ_TOOL];
const toolOf = name => TOOLS.find(tool => tool.id === name) || null;
const noFiles = { readText: async () => null, readImage: async () => null };

async function scratch(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/** A ledger that writes only when asked to: what is on disk is what a flush put there. */
async function ledger(t) {
  const baseDir = await scratch(t, 'resume-');
  const logs = new FilesystemAppendLog({ baseDir, flushIntervalMs: 60_000 });
  t.after(() => logs.stop());
  const runLog = new RunLog({ forceEnabled: true, store: new RunLedgerStore({ logs }) });
  t.after(() => runLog.stop());
  const onDisk = async () => {
    try {
      const text = await fs.readFile(logs.streamFilePath(`run:${RUN_ID}`), 'utf8');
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

const chunk = (fields, finish = null) => ({
  choices: [{ index: 0, delta: fields, finish_reason: finish }]
});
const textTurn = content => [chunk({ role: 'assistant', content }), chunk({}, 'stop'), '[DONE]'];
const toolTurn = calls => [
  chunk({
    tool_calls: calls.map(([name, args, id], index) => ({
      index,
      id,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) }
    }))
  }),
  chunk({}, 'tool_calls'),
  '[DONE]'
];

/** A loop whose model answers from `turns`; a turn `'hang'` never ends (and calls `onHang`). */
function loopWith(turns, runLog, { onHang } = {}) {
  const script = [...turns];
  const requests = [];
  const { client } = makeClient({
    maxRetries: 0,
    runLog,
    transport: async (request, ctx) => {
      requests.push(request);
      const next = script.shift();
      if (!next) throw new Error(`script exhausted after ${requests.length} calls`);
      if (next === 'hang') {
        onHang?.();
        return new Promise((_resolve, reject) =>
          ctx?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        );
      }
      return sseResponse(next);
    }
  });
  return { loop: new AgentLoop({ llmClient: client, runLog, logger: silentLogger }), requests };
}

/**
 * Run a loop until it reaches `dies` (a promise the test resolves where the
 * process would end), then read what is on disk, as the next process would.
 */
async function crash(t, { turns, messages, executeTool, flushBeforeDeath = false }) {
  const { runLog, onDisk } = await ledger(t);
  let died;
  const dead = new Promise(resolve => (died = resolve));
  const { loop, requests } = loopWith(turns, runLog, { onHang: () => died() });
  const controller = new AbortController();
  const running = loop
    .run({
      runId: RUN_ID,
      kind: 'chat',
      model: MODELS.openai,
      messages,
      tools: TOOLS,
      signal: controller.signal,
      executeTool: (call, ctx) => executeTool(call, ctx, died)
    })
    .catch(() => null);
  await dead;
  // The 2 s interval of the append log would have written this by now.
  if (flushBeforeDeath) await runLog.flushRun(RUN_ID);
  const events = await onDisk();
  controller.abort();
  // A call that never returns stays behind; the loop is not waited for.
  void running;
  return { events, requests };
}

/** The second process: a fresh loop that continues with the plan. */
async function continueWith(t, plan, { turns, executeTool, seams = [], tools = TOOLS }) {
  const { runLog } = await ledger(t);
  const { loop, requests } = loopWith(turns, runLog);
  const result = await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: plan.messages,
    tools,
    seams,
    resume: { messages: plan.messages, pendingCalls: plan.pendingCalls },
    executeTool
  });
  return { result, requests };
}

const never = () => new Promise(() => {});
const base = [{ role: 'user', content: 'Look up ACME-1 and close it.' }];

// ── the table ───────────────────────────────────────────────────────────────

test('mid model stream: the model is asked again with the same messages', async t => {
  const { events, requests } = await crash(t, {
    turns: ['hang'],
    messages: base,
    flushBeforeDeath: true,
    executeTool: never
  });
  // The model call has started: the header is recorded, the answer is not.
  const plan = await planResume({ events, files: noFiles, toolOf });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(plan.pendingCalls, []);
  assert.deepEqual(plan.messages, requests[0].body.messages);

  const again = await continueWith(t, plan, { turns: [textTurn('Done.')], executeTool: never });
  assert.equal(again.result.status, 'completed');
  assert.equal(again.result.content, 'Done.', 'one answer, nothing of the first attempt');
  assert.deepEqual(again.requests[0].body.messages, requests[0].body.messages);
});

test('result stored: the recorded result is used and nothing runs again', async t => {
  let reads = 0;
  const { events } = await crash(t, {
    turns: [toolTurn([['lookup_ticket', { key: 'ACME-1' }, 'call_r']]), 'hang'],
    messages: base,
    flushBeforeDeath: true,
    executeTool: async () => {
      reads += 1;
      return { status: 'open' };
    }
  });
  // Died while the model was asked the second time, after the result was recorded.
  const header = readJournal(events).header;
  assert.equal(header.messageCount, 3, 'the second call is the last one');
  const plan = await planResume({ events, files: noFiles, toolOf });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(plan.pendingCalls, [], 'the result is in the transcript of the second call');

  const again = await continueWith(t, plan, {
    turns: [textTurn('It is open.')],
    executeTool: async () => {
      reads += 1;
      return { status: 'open' };
    }
  });
  assert.equal(again.result.content, 'It is open.');
  assert.equal(reads, 1, 'the tool ran once');
});

test('result stored before the next model call: the recorded result takes the place of a run', async t => {
  let reads = 0;
  const { runLog, onDisk } = await ledger(t);
  const { loop } = loopWith(
    [toolTurn([['lookup_ticket', { key: 'ACME-1' }, 'call_r']]), textTurn('-')],
    runLog
  );
  let events = null;
  // The second model call reads what the first left on disk: the process
  // "dies" right before it.
  const originalRun = runLog.append.bind(runLog);
  runLog.append = (runId, type, data) => {
    const event = originalRun(runId, type, data);
    if (type === RUN_LOG_EVENTS.TOOL_RESULT && !events) {
      events = runLog.flushRun(runId).then(onDisk);
    }
    return event;
  };
  await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: base,
    tools: TOOLS,
    executeTool: async () => {
      reads += 1;
      return { status: 'open' };
    }
  });
  const plan = await planResume({ events: await events, files: noFiles, toolOf });
  assert.equal(plan.kind, 'continue');
  assert.equal(plan.pendingCalls.length, 1);
  assert.equal(plan.pendingCalls[0].disposition, 'result');
  assert.equal(plan.messages.at(-1).role, 'assistant');
  assert.equal(plan.messages.at(-1).tool_calls[0].id, 'call_r');

  const again = await continueWith(t, plan, {
    turns: [textTurn('It is open.')],
    executeTool: async () => {
      reads += 1;
      return { status: 'open' };
    }
  });
  assert.equal(again.result.content, 'It is open.');
  assert.equal(reads, 1, 'not run again');
  const toolMessage = again.requests[0].body.messages.find(message => message.role === 'tool');
  assert.match(toolMessage.content, /open/, 'the model gets the recorded result');
});

test('a read-only call started without a result runs again', async t => {
  let reads = 0;
  const { events } = await crash(t, {
    turns: [toolTurn([['lookup_ticket', { key: 'ACME-1' }, 'call_r']])],
    messages: base,
    flushBeforeDeath: true,
    executeTool: (_call, _ctx, died) => {
      reads += 1;
      died();
      return never();
    }
  });
  const plan = await planResume({ events, files: noFiles, toolOf });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(
    plan.pendingCalls.map(pending => [pending.call.id, pending.disposition]),
    [['call_r', 'run']]
  );
  const again = await continueWith(t, plan, {
    turns: [textTurn('It is open.')],
    executeTool: async () => {
      reads += 1;
      return { status: 'open' };
    }
  });
  assert.equal(again.result.status, 'completed');
  assert.equal(reads, 2, 'run again once');
});

test('a write started without a result is never repeated: the run stops and names the call', async t => {
  let writes = 0;
  const { events } = await crash(t, {
    turns: [toolTurn([['close_ticket', { key: 'ACME-1' }, 'call_w']])],
    messages: base,
    // Nothing flushed by hand: the flush rule put the call on disk.
    executeTool: (_call, _ctx, died) => {
      writes += 1;
      died();
      return never();
    }
  });
  const plan = await planResume({ events, files: noFiles, toolOf });
  assert.equal(plan.kind, 'stop');
  assert.equal(plan.code, RESUME_CODES.UNKNOWN_OUTCOME);
  // Ids only: the job record and the summary never hold the arguments.
  assert.deepEqual(plan.needs, [
    { kind: 'unknown_outcome', callId: 'call_w', toolId: 'close_ticket', action: 'close_ticket' }
  ]);
  assert.deepEqual(plan.call, {
    callId: 'call_w',
    toolId: 'close_ticket',
    action: 'close_ticket'
  });
  assert.equal(writes, 1);
});

// ── Run again ───────────────────────────────────────────────────────────────

test('Run again: the write runs once more under a new call id, with the transcript it had', async t => {
  let writes = 0;
  const { events, requests } = await crash(t, {
    turns: [toolTurn([['close_ticket', { key: 'ACME-1' }, 'call_w']])],
    messages: base,
    executeTool: (_call, _ctx, died) => {
      writes += 1;
      died();
      return never();
    }
  });
  const plan = await planRunAgain({
    events,
    files: noFiles,
    toolOf,
    callId: 'call_w',
    newCallId: 'rerun_1'
  });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(plan.call, { callId: 'call_w', newCallId: 'rerun_1', toolId: 'close_ticket' });
  assert.deepEqual(
    plan.pendingCalls.map(pending => [pending.call.id, pending.disposition]),
    [['rerun_1', 'run']]
  );
  // The model's answer names the call under its new id: the result is matched to it.
  assert.equal(plan.messages.at(-1).tool_calls[0].id, 'rerun_1');
  assert.deepEqual(plan.messages.slice(0, -1), base, 'the transcript the model had');
  assert.equal(requests.length, 1);

  const ran = [];
  const again = await continueWith(t, plan, {
    turns: [textTurn('Closed.')],
    executeTool: async call => {
      writes += 1;
      ran.push(call.id);
      return { closed: true };
    }
  });
  assert.equal(again.result.content, 'Closed.');
  assert.equal(writes, 2, 'once before the crash, once more on the choice');
  assert.deepEqual(ran, ['rerun_1']);
  const toolMessage = again.requests[0].body.messages.find(message => message.role === 'tool');
  assert.equal(toolMessage.tool_call_id, 'rerun_1');
});

test('Run again: the call passes the approval again under its new id, and nothing runs before it', async t => {
  let writes = 0;
  const { events } = await crash(t, {
    turns: [toolTurn([['close_ticket', { key: 'ACME-1' }, 'call_w']])],
    messages: base,
    executeTool: (_call, _ctx, died) => {
      writes += 1;
      died();
      return never();
    }
  });
  // The app asks before every write now; the stopped call had been approved.
  const gated = [{ ...WRITE_TOOL, requiresApproval: true }, READ_TOOL];
  const plan = await planRunAgain({
    events,
    files: noFiles,
    toolOf: name => gated.find(tool => tool.id === name) || null,
    callId: 'call_w',
    newCallId: 'rerun_1'
  });
  assert.equal(plan.kind, 'continue');
  const raised = [];
  const gate = approvalSeam(
    chatApprovalOptions({
      chatId: 'chat-1',
      headless: false,
      // The approval the stopped run used up: it names the old call.
      approvedCall: { callId: 'call_w', args: { key: 'ACME-1' } },
      buildLogData: () => ({}),
      logInteraction: async () => {},
      runLog: null,
      interactionService: {
        raise: async interaction => {
          raised.push(interaction);
          return { ...interaction, status: 'pending' };
        }
      }
    })
  );
  const again = await continueWith(t, plan, {
    turns: [],
    tools: gated,
    seams: [gate],
    executeTool: async () => {
      writes += 1;
      return { closed: true };
    }
  });
  assert.equal(again.result.status, 'paused');
  assert.equal(again.result.finishReason, 'approval');
  assert.equal(raised.length, 1, 'the person is asked');
  assert.equal(raised[0].source.toolCallId, 'rerun_1', 'for the call under its new id');
  assert.equal(writes, 1, 'nothing ran before the approval');
  assert.equal(again.requests.length, 0, 'the model is not asked either');
});

test('Run again: refused when the new run does not offer the call’s tool', async () => {
  const journal = [
    header({ messages: base, step: 1 }),
    assistant([['close_ticket', { key: 'A' }, 'c1']]),
    toolCall('close_ticket', 'c1')
  ];
  const plan = toolOfNew =>
    planRunAgain({
      events: journal,
      files: noFiles,
      toolOf: toolOfNew,
      callId: 'c1',
      newCallId: 'rerun_1'
    });
  assert.deepEqual(await plan(() => null), { kind: 'stop', code: RUN_AGAIN_CODES.TOOL_GONE });
  assert.equal((await plan(toolOf)).kind, 'continue');
  // The route's early check knows no tools: it does not judge them.
  assert.equal((await plan(undefined)).kind, 'continue');
});

test('Run again: refused for a call with a result, an unknown id or a changed transcript', async () => {
  const withResult = [
    header({ messages: base, step: 1 }),
    assistant([['close_ticket', { key: 'A' }, 'c1']]),
    toolCall('close_ticket', 'c1'),
    toolResult('close_ticket', 'c1', { closed: true })
  ];
  const plan = args => planRunAgain({ files: noFiles, toolOf, newCallId: 'rerun_1', ...args });
  assert.deepEqual(await plan({ events: withResult, callId: 'c1' }), {
    kind: 'stop',
    code: RUN_AGAIN_CODES.NOT_PENDING
  });
  const inFlight = withResult.slice(0, 3);
  assert.equal((await plan({ events: inFlight, callId: 'c9' })).code, RUN_AGAIN_CODES.NOT_PENDING);
  const changed = [
    header({ messages: base, step: 1, messagesHash: 'f'.repeat(64) }),
    ...inFlight.slice(1)
  ];
  assert.equal(
    (await plan({ events: changed, callId: 'c1' })).code,
    RESUME_CODES.TRANSCRIPT_CHANGED
  );
});

test("the provider's own parts of the answer come back, for Run again with the new call id", async () => {
  const answer = assistant([['close_ticket', { key: 'A' }, 'c1']]);
  const search = { toolResponse: { id: 's1', response: { found: 'x' } } };
  const callPart = id => ({ functionCall: { id, name: 'close_ticket', args: { key: 'A' } } });
  answer.data.providerContent = { provider: 'google', blocks: [search, callPart('c1')] };
  const journal = [header({ messages: base, step: 1 }), answer];
  const resumed = await planResume({ events: journal, files: noFiles, toolOf });
  assert.deepEqual(resumed.messages.at(-1).providerContent, answer.data.providerContent);
  const again = await planRunAgain({
    events: [...journal, toolCall('close_ticket', 'c1')],
    files: noFiles,
    toolOf,
    callId: 'c1',
    newCallId: 'rerun_1'
  });
  assert.deepEqual(again.messages.at(-1).providerContent.blocks, [search, callPart('rerun_1')]);
});

test('Run again: a second write without a result in the same answer is not repeated with it', async () => {
  const journal = [
    header({ messages: base, step: 1 }),
    assistant([
      ['lookup_ticket', { key: 'A' }, 'c0'],
      ['close_ticket', { key: 'A' }, 'c1'],
      ['close_ticket', { key: 'B' }, 'c2']
    ]),
    toolCall('lookup_ticket', 'c0'),
    toolResult('lookup_ticket', 'c0', { status: 'open' }),
    toolCall('close_ticket', 'c1'),
    toolCall('close_ticket', 'c2')
  ];
  const stopped = await planRunAgain({
    events: journal,
    files: noFiles,
    toolOf,
    callId: 'c1',
    newCallId: 'rerun_1'
  });
  assert.equal(stopped.code, RESUME_CODES.UNKNOWN_OUTCOME);
  // Without the second write: the read keeps its result, the chosen call runs.
  const one = await planRunAgain({
    events: journal.slice(0, -1),
    files: noFiles,
    toolOf,
    callId: 'c1',
    newCallId: 'rerun_1'
  });
  assert.deepEqual(
    one.pendingCalls.map(pending => [pending.call.id, pending.disposition]),
    [
      ['c0', 'result'],
      ['rerun_1', 'run'],
      ['c2', 'run']
    ]
  );
});

test('a write that had not started runs; the read before it that ran keeps its result', async () => {
  const journal = [
    header({ messages: base, step: 1 }),
    assistant([
      ['lookup_ticket', { key: 'A' }, 'c1'],
      ['close_ticket', { key: 'A' }, 'c2']
    ]),
    toolCall('lookup_ticket', 'c1'),
    toolResult('lookup_ticket', 'c1', '{"status":"open"}')
  ];
  const plan = await planResume({ events: journal, files: noFiles, toolOf });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(
    plan.pendingCalls.map(pending => [pending.call.id, pending.disposition]),
    [
      ['c1', 'result'],
      ['c2', 'run']
    ]
  );
  assert.equal(plan.pendingCalls[0].result, '{"status":"open"}');
});

/**
 * Run a loop whose one call returns `result`, and read what is on disk right
 * after its `tool/result` (before the next model call), as the next process
 * would. The loop goes on, so the request after the call shows the tool
 * message the model got.
 */
async function diesAfterResult(t, { tool = 'lookup_ticket', result, policies }) {
  const { runLog, onDisk } = await ledger(t);
  const { loop, requests } = loopWith(
    [toolTurn([[tool, { key: 'ACME-1' }, 'call_x']]), textTurn('-')],
    runLog
  );
  let events = null;
  const append = runLog.append.bind(runLog);
  runLog.append = (runId, type, data) => {
    const event = append(runId, type, data);
    if (type === RUN_LOG_EVENTS.TOOL_RESULT && !events) {
      events = runLog.flushRun(runId).then(onDisk);
    }
    return event;
  };
  await loop.run({
    runId: RUN_ID,
    kind: 'chat',
    model: MODELS.openai,
    messages: base,
    tools: TOOLS,
    ...(policies ? { policies } : {}),
    executeTool: async () => result
  });
  const toolMessage = requests[1].body.messages.find(message => message.role === 'tool');
  return {
    events: await events,
    seen: toolMessage.content,
    readSpill: ref => runLog.readSpill(RUN_ID, ref)
  };
}

test('a result longer than the ledger preview comes back whole, as the model got it', async t => {
  const result = `ACME-1 history: ${'entry; '.repeat(720)}`;
  assert.ok(result.length > 5000);
  const { events, seen, readSpill } = await diesAfterResult(t, { result });
  assert.equal(seen, result);
  const plan = await planResume({ events, files: noFiles, toolOf, readSpill });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(
    plan.pendingCalls.map(pending => [pending.call.id, pending.disposition]),
    [['call_x', 'result']]
  );
  const again = await continueWith(t, plan, { turns: [textTurn('Done.')], executeTool: never });
  const toolMessage = again.requests[0].body.messages.find(message => message.role === 'tool');
  assert.equal(toolMessage.content, result, 'the whole result, not the 1 KB preview');
});

test('a result over the transcript limit comes back as the bounded message the model got', async t => {
  const result = `ACME-1 attachments: ${'line of a long log; '.repeat(400)}`;
  const { events, seen, readSpill } = await diesAfterResult(t, {
    result,
    policies: { context: { spillThresholdBytes: 2048 } }
  });
  assert.equal(JSON.parse(seen).truncated, true, 'the model got the bounded wrapper');
  const plan = await planResume({ events, files: noFiles, toolOf, readSpill });
  assert.equal(plan.kind, 'continue');
  const again = await continueWith(t, plan, { turns: [textTurn('Done.')], executeTool: never });
  const toolMessage = again.requests[0].body.messages.find(message => message.role === 'tool');
  assert.equal(toolMessage.content, seen, 'the wrapper, not the spilled original');
});

test('a recorded result that cannot be read back counts as none: a write stops the run', async t => {
  const { events } = await diesAfterResult(t, {
    tool: 'close_ticket',
    result: `Closed. ${'note '.repeat(400)}`
  });
  const unreadable = async () => {
    throw new Error('gone');
  };
  const write = await planResume({ events, files: noFiles, toolOf, readSpill: unreadable });
  assert.equal(write.kind, 'stop');
  assert.equal(write.code, RESUME_CODES.UNKNOWN_OUTCOME);
  assert.deepEqual(write.needs, [
    { kind: 'unknown_outcome', callId: 'call_x', toolId: 'close_ticket', action: 'close_ticket' }
  ]);
  // A trusted read runs again instead.
  const asRead = await planResume({
    events,
    files: noFiles,
    toolOf: name => (name === 'close_ticket' ? READ_TOOL : toolOf(name)),
    readSpill: unreadable
  });
  assert.equal(asRead.kind, 'continue');
  assert.equal(asRead.pendingCalls[0].disposition, 'run');
});

test('a failed call gets its own recorded message; a result with a picture counts as none', async () => {
  const failed = '{"error":true,"message":"Tool execution failed: timeout"}';
  const journal = result => [
    header({ messages: base, step: 1 }),
    assistant([['close_ticket', { key: 'A' }, 'c1']]),
    toolCall('close_ticket', 'c1'),
    result
  ];
  const withError = toolResult('close_ticket', 'c1', failed);
  withError.data.error = { message: 'Tool execution failed: timeout', rateLimited: false };
  const plan = await planResume({ events: journal(withError), files: noFiles, toolOf });
  assert.equal(plan.pendingCalls[0].result, failed);
  const withImage = toolResult('close_ticket', 'c1', 'Here is the screenshot.');
  withImage.data.hasImage = true;
  const image = await planResume({ events: journal(withImage), files: noFiles, toolOf });
  assert.equal(image.kind, 'stop');
  assert.equal(image.code, RESUME_CODES.UNKNOWN_OUTCOME);
});

test('a tool named app__… is judged by the tool the run offered, never by its name', async () => {
  // An integration's tools are named `<instance>__<action>`; an MCP server's
  // prefix may be `app__`. A write of it is never repeated, whatever local app
  // happens to have the id after the prefix.
  const notify = { ...WRITE_TOOL, id: 'app__notify', name: 'app__notify', sideEffect: 'write' };
  const search = { ...READ_TOOL, id: 'app__search', name: 'app__search', sideEffect: 'read' };
  const offered = name => [notify, search].find(tool => tool.id === name) || null;
  const started = name => [
    header({ messages: base, step: 1 }),
    assistant([[name, { message: 'x' }, 'c1']]),
    toolCall(name, 'c1')
  ];
  const write = await planResume({
    events: started('app__notify'),
    files: noFiles,
    toolOf: offered
  });
  assert.equal(write.kind, 'stop');
  assert.equal(write.code, RESUME_CODES.UNKNOWN_OUTCOME);
  assert.deepEqual(write.call, { callId: 'c1', toolId: 'app__notify', action: 'app__notify' });
  const read = await planResume({
    events: started('app__search'),
    files: noFiles,
    toolOf: offered
  });
  assert.equal(read.kind, 'continue');
  assert.equal(read.pendingCalls[0].disposition, 'run');
  // A name the run did not offer is not known to be a read: it is not repeated.
  const unknown = await planResume({
    events: started('app__gone'),
    files: noFiles,
    toolOf: offered
  });
  assert.equal(unknown.code, RESUME_CODES.UNKNOWN_OUTCOME);
});

test('a journal that ended is not continued; one without a model call starts fresh', async () => {
  const ended = [
    { seq: 1, type: RUN_LOG_EVENTS.RUN_START, data: {} },
    header({ messages: base, step: 1 }),
    { seq: 9, type: RUN_LOG_EVENTS.RUN_END, data: { status: 'paused' } }
  ];
  assert.deepEqual(await planResume({ events: ended, files: noFiles, toolOf }), {
    kind: 'ended',
    status: 'paused'
  });
  const fresh = [{ seq: 1, type: RUN_LOG_EVENTS.RUN_START, data: {} }];
  assert.deepEqual(await planResume({ events: fresh, files: noFiles, toolOf }), {
    kind: 'fresh'
  });
});

test('a transcript that does not hash to what was recorded ends the run', async () => {
  const journal = [header({ messages: base, step: 1, messagesHash: 'f'.repeat(64) })];
  const plan = await planResume({ events: journal, files: noFiles, toolOf });
  assert.deepEqual(plan, { kind: 'stop', code: RESUME_CODES.TRANSCRIPT_CHANGED });
});

test('the copy follows the deltas of every call, and the loop call is the last of its purpose', () => {
  const first = [{ role: 'user', content: 'a' }];
  const second = [...first, { role: 'assistant', content: 'b' }];
  const events = [
    header({ messages: first, step: 1 }),
    {
      seq: 2,
      type: RUN_LOG_EVENTS.REQUEST_HEADER,
      data: {
        step: 0,
        purpose: 'context-compaction',
        reason: 'append',
        messagesDelta: [second[1]],
        messageCount: 2,
        messagesHash: hashPayload(second)
      }
    }
  ];
  const journal = readJournal(events);
  assert.equal(journal.header.step, 1, 'the loop call, not the compaction');
  assert.deepEqual(journal.messages, first);
});

// ── files ───────────────────────────────────────────────────────────────────

const PICTURE = Buffer.from('a small picture');
const PAGE = Buffer.from('a scanned page').toString('base64');
const DOC_TEXT = 'Terms of the contract.\nSection 1.';
const doc = {
  fileId: 'file_doc1',
  id: 'file_doc1',
  fileName: 'contract.pdf',
  fileType: 'application/pdf',
  content: DOC_TEXT,
  chatFile: true,
  origin: 'upload'
};

/** The messages as the model got them: an upload, a picture and a scanned page. */
function withFiles() {
  return [
    { role: 'system', content: 'You are helpful.' },
    {
      role: 'user',
      content: `${documentBlock(doc)}\nSummarise it.`,
      fileData: [doc],
      imageData: [
        {
          base64: `data:image/png;base64,${PICTURE.toString('base64')}`,
          fileType: 'image/png',
          fileId: 'file_pic1'
        },
        { base64: PAGE, fileType: 'image/jpeg', fileId: 'file_scan1', page: 0 }
      ]
    }
  ];
}

const withoutFileData = messages =>
  messages.map(message => {
    if (message.fileData === undefined) return message;
    const { fileData: _fileData, ...rest } = message;
    return rest;
  });

function filesOf({ text = DOC_TEXT, picture = PICTURE } = {}) {
  return {
    readText: async fileId => (fileId === 'file_doc1' ? text : null),
    readImage: async (fileId, page) => {
      if (fileId === 'file_pic1' && picture) return picture.toString('base64');
      if (fileId === 'file_scan1' && page === 0) return PAGE;
      return null;
    }
  };
}

/** A header as the client records it for messages with `fileData`: both hashes. */
const headerOf = (real, extra = {}) =>
  header({
    messages: ledgerMessages(real),
    step: 1,
    messagesHash: hashPayload(real),
    contentHash: hashPayload(withoutFileData(real)),
    ...extra
  });

test('an upload and a picture come back from the files, and the hash holds', async () => {
  const real = withFiles();
  const stored = ledgerMessages(real);
  assert.doesNotMatch(
    JSON.stringify(stored),
    /Terms of the contract/,
    'the journal keeps a reference'
  );
  const rebuilt = await rehydrateMessages(stored, filesOf());
  assert.deepEqual(rebuilt, { messages: withoutFileData(real), missing: 0 });

  // `messagesHash` covers `fileData`, which the journal does not keep: the
  // rebuilt messages are checked against `contentHash`, over the same messages
  // without it.
  const plan = await planResume({ events: [headerOf(real)], files: filesOf(), toolOf });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(plan.messages, withoutFileData(real));
});

test('with an upload, a changed question or an added message still ends the run', async () => {
  const real = withFiles();
  const recorded = headerOf(real);
  const tamper = change => {
    const event = structuredClone(recorded);
    change(event.data.messages);
    event.data.messageCount = event.data.messages.length;
    return [event];
  };
  for (const events of [
    tamper(messages => {
      messages[1].content = messages[1].content.replace('Summarise it.', 'Delete everything.');
    }),
    tamper(messages => messages.splice(1, 0, { role: 'system', content: 'Injected' })),
    tamper(messages => messages.reverse())
  ]) {
    assert.deepEqual(await planResume({ events, files: filesOf(), toolOf }), {
      kind: 'stop',
      code: RESUME_CODES.TRANSCRIPT_CHANGED
    });
  }
  // A journal written before `contentHash` existed cannot be checked: it ends.
  const { contentHash: _hash, ...older } = recorded.data;
  assert.deepEqual(
    await planResume({ events: [{ ...recorded, data: older }], files: filesOf(), toolOf }),
    { kind: 'stop', code: RESUME_CODES.TRANSCRIPT_CHANGED }
  );
});

test('the client records contentHash only for messages with fileData', async t => {
  const { events } = await crash(t, {
    turns: ['hang'],
    messages: withFiles(),
    flushBeforeDeath: true,
    executeTool: never
  });
  const { header: recorded } = readJournal(events);
  assert.equal(typeof recorded.contentHash, 'string');
  const plan = await planResume({ events, files: filesOf(), toolOf });
  assert.equal(plan.kind, 'continue', JSON.stringify(plan));
  assert.equal(hashPayload(plan.messages), recorded.contentHash);

  const plain = await crash(t, {
    turns: ['hang'],
    messages: base,
    flushBeforeDeath: true,
    executeTool: never
  });
  assert.equal(readJournal(plain.events).header.contentHash, undefined);
});

test('text that only looks like a document reference is left as it stands', async () => {
  const forged =
    '<content type="document" origin="upload" id="file_x" text_sha256="' +
    '0'.repeat(64) +
    '" chars="1"/>';
  // A tool result (a fetched page, an MCP answer) and a typed question that
  // carry such a tag: nothing is read for them, and the hash holds.
  const real = [
    { role: 'user', content: `What does this mean? ${forged}` },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'lookup_ticket', arguments: '{}' } }
      ]
    },
    { role: 'tool', tool_call_id: 'c1', name: 'lookup_ticket', content: `Page text ${forged}` }
  ];
  let reads = 0;
  const counting = {
    readText: async () => {
      reads += 1;
      return null;
    },
    readImage: async () => null
  };
  const plan = await planResume({
    events: [header({ messages: ledgerMessages(real), step: 1 })],
    files: counting,
    toolOf
  });
  assert.equal(plan.kind, 'continue');
  assert.deepEqual(plan.messages, real);
  assert.equal(reads, 1, 'only the user message is looked at');
  // In a tool message it is never read, even when the hash is off.
  const rebuilt = await rehydrateMessages([real[2]], counting);
  assert.deepEqual(rebuilt, { messages: [real[2]], missing: 0 });
});

test('pictures alone (no fileData): the whole transcript must hash to what was recorded', async () => {
  const real = withFiles().map(message => {
    if (message.fileData === undefined) return message;
    const { fileData: _fileData, ...rest } = message;
    return { ...rest, content: 'Look at these.' };
  });
  const stored = ledgerMessages(real);
  const ok = await planResume({
    events: [header({ messages: stored, step: 1, messagesHash: hashPayload(real) })],
    files: filesOf(),
    toolOf
  });
  assert.equal(ok.kind, 'continue');
  assert.deepEqual(ok.messages, real);
  const changed = await planResume({
    events: [header({ messages: stored, step: 1, messagesHash: hashPayload([...real, {}]) })],
    files: filesOf(),
    toolOf
  });
  assert.deepEqual(changed, { kind: 'stop', code: RESUME_CODES.TRANSCRIPT_CHANGED });
});

test('a deleted file or a changed one ends the run as interrupted', async () => {
  const events = [headerOf(withFiles())];
  for (const files of [
    filesOf({ picture: null }),
    filesOf({ text: null }),
    filesOf({ text: `${DOC_TEXT} (edited)` }),
    filesOf({ picture: Buffer.from('another picture') })
  ]) {
    assert.deepEqual(await planResume({ events, files, toolOf }), {
      kind: 'stop',
      code: RESUME_CODES.FILE_MISSING
    });
  }
});

describe('the files of a turn in a real chat file repository', () => {
  const CHAT = 'chat-resume-files';
  const scope = { type: 'chat', id: CHAT };
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(40, 7)
  ]);
  let tmpDir;
  let provider;
  let repo;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-files-'));
    provider = new FilesystemStorageProvider({ baseDir: tmpDir });
    await provider.initialize();
    repo = new ChatFileRepository({ documents: provider.documents, blobs: provider.blobs });
  });

  afterEach(async () => {
    await provider?.shutdown?.();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  /** The user message as the model gets it, made by the turn path from an upload and a picture. */
  async function turnMessage() {
    const { promptMessage } = await prepareTurnFiles({
      chatId: CHAT,
      ownerId: 'ada',
      message: {
        role: 'user',
        content: 'Summarise the notes and describe the picture.',
        fileData: {
          type: 'document',
          fileName: 'notes.txt',
          fileType: 'text/plain',
          content: 'Meeting notes.\nAction: ship it.'
        },
        imageData: {
          type: 'image',
          fileName: 'board.png',
          fileType: 'image/png',
          fileSize: PNG.length,
          base64: `data:image/png;base64,${PNG.toString('base64')}`
        }
      },
      store: repo
    });
    // A scanned page of a stored PDF, as the turn sends it.
    const scan = await repo.put(scope, {
      name: 'scan.pdf',
      mimeType: 'application/pdf',
      text: '',
      pageImages: [PAGE]
    });
    return {
      role: 'user',
      content: renderUserMessage({ content: promptMessage.content, files: promptMessage.fileData }),
      fileData: promptMessage.fileData,
      imageData: [
        ...[promptMessage.imageData].flat(),
        { base64: PAGE, fileType: 'image/jpeg', fileId: scan.id, page: 0 }
      ]
    };
  }

  it('reads them back through chatFileLookup: the messages are the ones the model got', async () => {
    const real = [{ role: 'system', content: 'You are helpful.' }, await turnMessage()];
    const stored = ledgerMessages(real);
    assert.doesNotMatch(JSON.stringify(stored), /Action: ship it/, 'the journal keeps a reference');
    assert.ok([stored[1].imageData].flat().every(image => image.base64 === undefined));
    const files = chatFileLookup({ scopes: [scope], repository: repo });
    const plan = await planResume({ events: [headerOf(real)], files, toolOf });
    assert.equal(plan.kind, 'continue', JSON.stringify(plan));
    assert.deepEqual(plan.messages, withoutFileData(real));
  });

  it('a file deleted before the resume ends the run with RESUME_FILE_MISSING', async () => {
    const message = await turnMessage();
    const real = [message];
    const [document] = [message.fileData].flat();
    await repo.delete(scope, document.fileId || document.id);
    const files = chatFileLookup({ scopes: [scope], repository: repo });
    assert.deepEqual(await planResume({ events: [headerOf(real)], files, toolOf }), {
      kind: 'stop',
      code: RESUME_CODES.FILE_MISSING
    });
  });

  it('a file in another scope is not found', async () => {
    const real = [await turnMessage()];
    const files = chatFileLookup({
      scopes: [{ type: 'chat', id: 'another-chat' }],
      repository: repo
    });
    assert.equal(
      (await planResume({ events: [headerOf(real)], files, toolOf })).code,
      RESUME_CODES.FILE_MISSING
    );
  });
});

// ── the pickup ──────────────────────────────────────────────────────────────

test('the pickup: resumable, this format, attempts and age decide', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const head = {
    resumable: true,
    formatVersion: JOB_FORMAT_VERSION,
    createdAt: '2026-11-30T11:00:00Z'
  };
  const settings = { maxAttempts: 2, resumeMaxAgeMinutes: 30 };
  const latest = (attempt, minutesAgo, state = 'running') => ({
    attempt,
    state,
    heartbeatAt: new Date(now - minutesAgo * 60_000).toISOString()
  });
  const verdict = (h, l, s = settings) => pickupVerdict({ head: h, latest: l, now, settings: s });

  assert.deepEqual(verdict(head, latest(1, 1)), { pickup: true, attempt: 2 });
  assert.deepEqual(verdict({ ...head, resumable: false }, latest(1, 1)), {
    pickup: false,
    code: RESUME_CODES.INTERRUPTED
  });
  assert.deepEqual(verdict({ ...head, formatVersion: JOB_FORMAT_VERSION - 1 }, latest(1, 1)), {
    pickup: false,
    code: RESUME_CODES.FORMAT
  });
  // Picked up twice already (attempt 3): a third pickup is over maxAttempts.
  assert.deepEqual(verdict(head, latest(2, 1)), { pickup: true, attempt: 3 });
  assert.deepEqual(verdict(head, latest(3, 1)), {
    pickup: false,
    code: RESUME_CODES.PICKUP_LIMIT
  });
  // A restored backup: the last sign of life is days old.
  assert.deepEqual(verdict(head, latest(1, 3 * 24 * 60)), {
    pickup: false,
    code: RESUME_CODES.EXPIRED
  });
  assert.deepEqual(verdict(head, latest(1, 1), { ...settings, resumeMaxAgeMinutes: 0 }), {
    pickup: false,
    code: RESUME_CODES.EXPIRED
  });
  // Put back at a shutdown: the attempt is kept and not counted as a pickup.
  assert.equal(pickupAttemptOf(latest(2, 1, 'released')), 2);
  // The sweep's fence (`released` with the reason `recovered`) is no release by
  // the holder: it keeps nothing.
  assert.equal(pickupAttemptOf({ ...latest(2, 1, 'released'), reason: 'recovered' }), 3);
  assert.deepEqual(verdict(head, latest(3, 1, 'released')), { pickup: true, attempt: 3 });
});

// ── journal events, by hand ─────────────────────────────────────────────────

let seq = 100;
function header({ messages, step, messagesHash, contentHash }) {
  seq += 1;
  return {
    seq,
    type: RUN_LOG_EVENTS.REQUEST_HEADER,
    data: {
      step,
      purpose: 'agent-step',
      reason: 'initial',
      messages,
      messageCount: messages.length,
      messagesHash: messagesHash || hashPayload(messages),
      ...(contentHash ? { contentHash } : {})
    }
  };
}

function assistant(calls) {
  seq += 1;
  return {
    seq,
    type: RUN_LOG_EVENTS.MESSAGE_ASSISTANT,
    data: {
      step: 1,
      content: '',
      toolCalls: calls.map(([name, args, id], index) => ({
        id,
        index,
        type: 'function',
        name,
        arguments: JSON.stringify(args)
      }))
    }
  };
}

function toolCall(toolId, callId) {
  seq += 1;
  return { seq, type: RUN_LOG_EVENTS.TOOL_CALL, data: { step: 1, callId, toolId, name: toolId } };
}

function toolResult(toolId, callId, resultPreview) {
  seq += 1;
  return {
    seq,
    type: RUN_LOG_EVENTS.TOOL_RESULT,
    data: { step: 1, callId, toolId, name: toolId, resultPreview, durationMs: 1 }
  };
}
