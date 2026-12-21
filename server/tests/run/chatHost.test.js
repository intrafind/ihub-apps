// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The chat turn lives in `services/run/hosts/ChatHost.js`; `ChatService.runTurn`
 * hands it over with the service as the host's collaborator.
 *
 * `ChatService.js` imports the chat host, and the chat host imports the run
 * service; neither imports `ChatService.js` back (the chat turn's policies live
 * in `chat/chatTurnPolicies.js`, and the run service loads the chat service on
 * demand). Each module is loaded first in a process of its own, so a cycle that
 * comes back and reads a name while the modules are evaluated fails here. What
 * a turn does is pinned by `chatTurn.test.js` and the goldens.
 *
 * Run: node --test server/tests/run/chatHost.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ChatHost,
  answerFields,
  limitOriginOf,
  loopStartOf,
  turnBudgets
} from '../../services/run/hosts/ChatHost.js';
import { pausedTurnTranscript } from '../../services/chat/chatToolApproval.js';
import { CONTEXT_WRAP_UP_NUDGE } from '../../services/loop/nudges.js';
import ChatService from '../../services/chat/ChatService.js';
import { chatApprovalOptions } from '../../services/chat/chatSeams.js';
import { RESUME_CODES, RUN_AGAIN_CODES } from '../../services/run/jobs/resume.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FilesystemStorageProvider } from '../../storage/providers/filesystem/index.js';
import { ChatRepository } from '../../services/chat/ChatRepository.js';
import {
  materializeAssistantTurn,
  materializeUserTurn
} from '../../services/chat/chatMaterializer.js';
import { observeEnvelope } from '../../services/chat/runActivity.js';
import { hashPayload } from '../../services/loop/RunLog.js';
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../../shared/runEvents.js';

const run = promisify(execFile);
const HOST = fileURLToPath(new URL('../../services/run/hosts/ChatHost.js', import.meta.url));
const SERVICE = fileURLToPath(new URL('../../services/chat/ChatService.js', import.meta.url));
const RUN_SERVICE = fileURLToPath(new URL('../../services/run/RunService.js', import.meta.url));

/** The file URL of `file`, escaped, so a checkout path with `#` or `?` still imports. */
const moduleUrl = file => JSON.stringify(pathToFileURL(file).href);

/** Load `first` in a fresh process and report what both modules export. */
async function loadFirst(first) {
  const script = [
    `await import(${moduleUrl(first)});`,
    `const host = await import(${moduleUrl(HOST)});`,
    `const service = await import(${moduleUrl(SERVICE)});`,
    'console.log(JSON.stringify([typeof host.ChatHost, typeof service.default]));'
  ].join('\n');
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], {
    timeout: 60000
  });
  return JSON.parse(stdout.trim().split('\n').pop());
}

describe('ChatHost', () => {
  for (const [name, first] of [
    ['ChatService.js', SERVICE],
    ['ChatHost.js', HOST],
    ['RunService.js', RUN_SERVICE]
  ]) {
    it(`loads when ${name} is imported first`, async () => {
      assert.deepEqual(await loadFirst(first), ['function', 'function']);
    });
  }

  it('neither the chat host nor the run service imports ChatService.js', async () => {
    const { readFile } = await import('node:fs/promises');
    for (const file of [HOST, RUN_SERVICE]) {
      const source = await readFile(file, 'utf8');
      assert.doesNotMatch(source, /^import[^;]*from '[^']*\/ChatService\.js';/m, file);
    }
  });

  it('keeps the service as its collaborator', () => {
    const service = new ChatService({ runTool: async () => ({}) });
    const host = new ChatHost(service);
    assert.equal(host.svc, service);
    assert.equal(typeof host.runTurn, 'function');
  });

  it('runs the turn of ChatService.runTurn with the same parameters and result', async () => {
    const service = new ChatService({ runTool: async () => ({}) });
    const params = { chatId: 'c1', streaming: false };
    const result = { runId: 'r1', status: 'completed' };
    const seen = [];
    const original = ChatHost.prototype.runTurn;
    ChatHost.prototype.runTurn = async function (given) {
      seen.push({ svc: this.svc, given });
      return result;
    };
    try {
      assert.equal(await service.runTurn(params), result);
    } finally {
      ChatHost.prototype.runTurn = original;
    }
    assert.equal(seen.length, 1);
    assert.equal(seen[0].svc, service);
    assert.equal(seen[0].given, params);
  });
  it('hands the approval seam whether the chat may keep a grant (a personal app of another)', () => {
    const host = new ChatHost(new ChatService({ runTool: async () => ({}) }));
    const turn = chatGrants => ({
      chatId: 'c1',
      runId: 'r1',
      streaming: false,
      persist: null,
      log: () => ({}),
      app: { id: 'a1' },
      model: { id: 'm1' },
      toolApproval: { grants: ['t1'], resume: null, chatGrants }
    });
    assert.equal(host._turnParts(turn(false)).approval.chatGrants, false);
    assert.equal(host._turnParts(turn(true)).approval.chatGrants, true);
    assert.deepEqual(host._turnParts(turn(false)).approval.grants, ['t1']);
  });
});

describe('a turn continued after a restart (resumePlan)', () => {
  const call = (id, name) => ({ id, type: 'function', function: { name, arguments: '{}' } });
  const question = { role: 'user', content: 'Look up both tickets, then close one.' };
  const steps = [
    { role: 'system', content: 'You are helpful.' },
    { role: 'user', content: 'An earlier question.' },
    { role: 'assistant', content: 'An earlier answer.' },
    question,
    { role: 'assistant', content: null, tool_calls: [call('c1', 'lookup')] },
    { role: 'tool', tool_call_id: 'c1', content: 'ticket 1' },
    { role: 'assistant', content: null, tool_calls: [call('c2', 'lookup')] },
    { role: 'tool', tool_call_id: 'c2', content: 'ticket 2' },
    { role: 'user', content: CONTEXT_WRAP_UP_NUDGE },
    { role: 'assistant', content: null, tool_calls: [call('c3', 'close')] }
  ];

  it('starts at the turn’s question, so a later pause keeps the steps before the restart', () => {
    const plan = {
      kind: 'continue',
      messages: steps,
      pendingCalls: [{ call: call('c3', 'close'), disposition: 'run' }]
    };
    const start = loopStartOf({ llmMessages: [], stream: null, resumePlan: plan });
    assert.equal(start.messages, steps);
    assert.deepEqual(start.resume, { messages: steps, pendingCalls: plan.pendingCalls });
    assert.equal(start.startMessage, question, 'the question, not the step before the last answer');
    // The resumed step pauses on an approval: what is kept for its continuation.
    const paused = [...steps, { role: 'tool', tool_call_id: 'c3', content: 'awaiting_approval' }];
    const transcript = pausedTurnTranscript(paused, {
      startMessage: start.startMessage,
      toolCallId: 'c3'
    });
    assert.deepEqual(
      transcript.filter(m => m.role === 'tool').map(m => m.tool_call_id),
      ['c1', 'c2', 'c3'],
      'the results of steps 1 and 2 stay'
    );
  });

  it('a plan without a call of the last answer starts at the question as well', () => {
    const messages = steps.slice(0, 8);
    const start = loopStartOf({
      llmMessages: [],
      stream: null,
      resumePlan: { kind: 'continue', messages, pendingCalls: [] }
    });
    assert.equal(start.startMessage, question);
  });
});

// ── a run that stopped at a call whose outcome is unknown ────────────────────

/** The journal of a run that stopped while the write `mail__send` ran. */
function stoppedJournal({ messagesHash } = {}) {
  const messages = [{ role: 'user', content: 'Send the report to the team.' }];
  return [
    { seq: 1, ts: '2026-12-01T10:41:00.000Z', type: RUN_LOG_EVENTS.RUN_START, data: {} },
    {
      seq: 2,
      ts: '2026-12-01T10:41:01.000Z',
      type: RUN_LOG_EVENTS.REQUEST_HEADER,
      data: {
        step: 1,
        purpose: 'agent-step',
        reason: 'initial',
        messages,
        messageCount: messages.length,
        messagesHash: messagesHash || hashPayload(messages)
      }
    },
    {
      seq: 3,
      ts: '2026-12-01T10:41:02.000Z',
      type: RUN_LOG_EVENTS.MESSAGE_ASSISTANT,
      data: {
        step: 1,
        content: '',
        toolCalls: [{ id: 'call_mail', name: 'mail__send', arguments: '{"to":"team"}' }]
      }
    },
    {
      seq: 4,
      ts: '2026-12-01T10:42:00.000Z',
      type: RUN_LOG_EVENTS.TOOL_CALL,
      data: {
        step: 1,
        callId: 'call_mail',
        toolId: 'mail__send',
        name: 'mail__send',
        args: { to: 'team' }
      }
    }
  ];
}

const MAIL_TOOL = { id: 'mail__send', name: 'mail__send', sideEffect: 'write' };

/** A summary store of one run, as `RunSummaryRepository.changeAttention` works. */
function summariesOf(attention) {
  const state = { attention };
  return {
    state,
    get: async () => ({ attention: state.attention }),
    changeAttention: async (_runId, change) => {
      const next = change(state.attention);
      if (next === undefined) return { changed: false, attention: state.attention };
      state.attention = next;
      return { changed: true, attention: next };
    }
  };
}

describe('"Run again" as the new run plans it (_planRunAgain)', () => {
  const turnOf = (loopTools = [MAIL_TOOL]) => ({
    chatId: 'chat-1',
    runId: 'chat-new',
    loopTools,
    runAgain: { runId: 'chat-stopped', callId: 'call_mail' }
  });
  const hostWith = events =>
    new ChatHost({ runLog: { readEvents: async () => events, readSpill: async () => '' } });

  it('continues the transcript with the call under a new id', async () => {
    const turn = turnOf();
    const stopped = await hostWith(stoppedJournal())._planRunAgain(turn);
    assert.equal(stopped, null);
    assert.equal(turn.resumePlan.kind, 'continue');
    const [pending] = turn.resumePlan.pendingCalls;
    assert.equal(pending.disposition, 'run');
    assert.match(pending.call.id, /^rerun_[0-9a-f]{32}$/);
    assert.equal(turn.runAgain.call.callId, 'call_mail');
    assert.equal(turn.runAgain.call.newCallId, pending.call.id);
  });

  it('is refused, and nothing runs, when the transcript changed in the meantime', async () => {
    const turn = turnOf();
    const stopped = await hostWith(stoppedJournal({ messagesHash: 'f'.repeat(64) }))._planRunAgain(
      turn
    );
    assert.equal(stopped.status, 'error');
    assert.equal(stopped.refusal.code, 'RUN_AGAIN_NOT_AVAILABLE');
    assert.equal(stopped.refusal.details.reason, RESUME_CODES.TRANSCRIPT_CHANGED);
    assert.equal(turn.resumePlan, undefined, 'nothing to run');
  });

  it('is refused when the app no longer offers the tool of the call', async () => {
    const turn = turnOf([]);
    const stopped = await hostWith(stoppedJournal())._planRunAgain(turn);
    assert.equal(stopped.refusal.code, 'RUN_AGAIN_NOT_AVAILABLE');
    assert.equal(stopped.refusal.details.reason, RUN_AGAIN_CODES.TOOL_GONE);
    assert.match(stopped.refusal.message, /no longer offers the tool/);
    assert.equal(turn.resumePlan, undefined, 'nothing to run');
  });

  it('carries no approval of the run that stopped: the new call is asked for again', async () => {
    const host = new ChatHost(new ChatService({ runTool: async () => ({}) }));
    const turn = {
      chatId: 'chat-1',
      runId: 'chat-new',
      streaming: false,
      persist: null,
      log: () => ({}),
      app: { id: 'a1' },
      model: { id: 'm1' },
      runAgain: { runId: 'chat-stopped', callId: 'call_mail' },
      resumePlan: { kind: 'continue', messages: [], pendingCalls: [] },
      toolApproval: { grants: [], resume: null }
    };
    assert.equal(host._turnParts(turn).approval.approvedCall, null);
    // Even an approval of the stopped call does not admit the call under its new id.
    const options = chatApprovalOptions({
      chatId: 'chat-1',
      headless: false,
      approvedCall: { callId: 'call_mail', args: { to: 'team' } },
      buildLogData: () => ({}),
      logInteraction: async () => {}
    });
    const info = id => ({
      toolId: 'mail__send',
      toolDef: MAIL_TOOL,
      call: { id },
      args: { to: 'team' }
    });
    assert.equal(options.isGranted(info('rerun_0123')), false);
  });
});

describe('a message written instead of choosing (_tellUnknownOutcome)', () => {
  const question = { role: 'user', content: 'Send the report to the team.' };
  const fresh = { role: 'user', content: 'Did that go out?' };
  const waiting = {
    code: 'UNKNOWN_OUTCOME',
    needs: [{ kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send' }]
  };
  const turnOf = () => ({
    chatId: 'chat-1',
    runId: 'chat-next',
    loopTools: [MAIL_TOOL],
    llmMessages: [{ role: 'system', content: 'You help.' }, question, fresh],
    afterAttention: { runId: 'chat-stopped', needs: waiting.needs }
  });

  it('tells the model the call and its unknown outcome before the message, and resolves the choice', async () => {
    const summaries = summariesOf(waiting);
    const host = new ChatHost({
      runLog: { readEvents: async () => stoppedJournal() },
      runSummaries: summaries
    });
    const turn = turnOf();
    await host._tellUnknownOutcome(turn);
    const roles = turn.llmMessages.map(message => message.role);
    assert.deepEqual(roles, ['system', 'user', 'assistant', 'tool', 'user']);
    assert.equal(turn.llmMessages[2].tool_calls[0].id, 'call_mail');
    const result = JSON.parse(turn.llmMessages[3].content);
    assert.equal(result.status, 'unknown_outcome');
    assert.equal(turn.llmMessages.at(-1), fresh, 'the new message stays last');
    assert.equal(summaries.state.attention.resolution, 'continued');
    assert.ok(summaries.state.attention.resolvedAt);
  });

  it('tells nothing for a call that was run again already', async () => {
    const summaries = summariesOf({ ...waiting, resolution: 'rerun' });
    const host = new ChatHost({
      runLog: { readEvents: async () => stoppedJournal() },
      runSummaries: summaries
    });
    const turn = turnOf();
    await host._tellUnknownOutcome(turn);
    assert.equal(turn.llmMessages.length, 3);
    assert.equal(summaries.state.attention.resolution, 'rerun');
  });

  it('after "Leave as is" still tells the model, and keeps that choice', async () => {
    const summaries = summariesOf({ ...waiting, resolution: 'left' });
    const host = new ChatHost({
      runLog: { readEvents: async () => stoppedJournal() },
      runSummaries: summaries
    });
    const turn = turnOf();
    await host._tellUnknownOutcome(turn);
    assert.equal(turn.llmMessages.length, 5);
    assert.equal(summaries.state.attention.resolution, 'left');
  });
});

describe('the stored activity of a turn picked up after a restart', () => {
  const RUN_ID = 'chat-00000000-0000-4000-8000-0000000000a7';
  const CHAT_ID = 'chat-restart-activity';
  const OWNER = 'user-1';
  const writeTool = {
    id: 'close_ticket',
    name: 'close_ticket',
    description: 'Close a ticket',
    parameters: { type: 'object', properties: {} },
    sideEffect: 'write'
  };
  const question = [{ role: 'user', content: 'Close ACME-1.' }];
  let seq = 0;
  const event = (type, data) => {
    seq += 1;
    return {
      seq,
      ts: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
      runId: RUN_ID,
      type,
      data
    };
  };
  /** A journal: one write call, started; `withResult` adds its result. */
  const journal = ({ callId = 'c1', withResult = false } = {}) => [
    event(RUN_LOG_EVENTS.RUN_START, { kind: 'chat' }),
    event(RUN_LOG_EVENTS.REQUEST_HEADER, {
      step: 1,
      purpose: 'agent-step',
      reason: 'initial',
      messages: question,
      messageCount: question.length,
      messagesHash: hashPayload(question)
    }),
    event(RUN_LOG_EVENTS.MESSAGE_ASSISTANT, {
      step: 1,
      content: '',
      toolCalls: [{ id: callId, index: 0, type: 'function', name: 'close_ticket', arguments: '{}' }]
    }),
    event(RUN_LOG_EVENTS.TOOL_CALL, {
      step: 1,
      callId,
      toolId: 'close_ticket',
      name: 'close_ticket',
      title: 'Close ticket',
      args: {}
    }),
    ...(withResult
      ? [
          event(RUN_LOG_EVENTS.TOOL_RESULT, {
            step: 1,
            callId,
            toolId: 'close_ticket',
            name: 'close_ticket',
            resultPreview: 'Closed.',
            durationMs: 3
          })
        ]
      : [])
  ];

  async function withRepository(fn) {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chathost-restart-'));
    const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
    await provider.initialize();
    const quiet = { debug() {}, info() {}, warn() {}, error() {} };
    const repository = new ChatRepository({
      documents: provider.documents,
      locks: provider.locks,
      logger: quiet
    });
    try {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: OWNER,
        identityMode: 'default',
        appId: 'chat',
        modelId: 'gpt-4o',
        runId: RUN_ID,
        content: 'Close ACME-1.'
      });
      await fn(repository);
    } finally {
      await provider.shutdown();
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  }

  const callIdsOf = activity => (activity?.toolActivity?.items || []).map(item => item.id);

  it('a run that cannot go on (UNKNOWN_OUTCOME) stores the call it could not continue', async () => {
    await withRepository(async repository => {
      const events = journal();
      const host = new ChatHost({
        runLog: {
          resumeAfterRestart: async () => ({ start: events[0], events }),
          readSpill: async () => {
            throw new Error('none');
          }
        },
        _endLedgerRun: () => {}
      });
      const turn = {
        runId: RUN_ID,
        chatId: CHAT_ID,
        restartResume: { attempt: 2, reason: 'pickup' },
        loopTools: [writeTool],
        toolSearch: null,
        persist: { repository },
        startedAt: Date.now()
      };
      const stopped = await host._planRestart(turn);
      assert.ok(stopped, 'the turn ends here');
      assert.equal(turn.resumePlan.code, 'UNKNOWN_OUTCOME');
      const { messages } = await repository.getMessages(CHAT_ID);
      const answer = messages.at(-1);
      assert.equal(answer.role, 'assistant');
      assert.deepEqual(callIdsOf(answer.activity), ['c1'], 'the call that was in flight');
    });
  });

  it('a continued run stores the calls made before the restart and its own', async () => {
    await withRepository(async repository => {
      const turn = {
        runId: RUN_ID,
        chatId: CHAT_ID,
        resumeJournaled: true,
        resumeEvents: journal({ withResult: true }),
        persist: {
          repository,
          silent: true,
          questionStored: true,
          ownerId: OWNER,
          identityMode: 'default'
        },
        app: { id: 'chat' },
        model: { id: 'gpt-4o' },
        stream: { emit: () => null, runId: null }
      };
      const host = new ChatHost({ _appendUserMessageEvent: () => {} });
      assert.equal(await host._storeQuestion(turn), null);
      // The continued run's own frames, as its stream emits them.
      const live = (type, data) =>
        observeEnvelope({ v: 2, seq: 0, runId: RUN_ID, ts: new Date().toISOString(), type, data });
      live(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
      live(SSE_V2_EVENTS.RUN_RESUMED, { attempt: 2, reason: 'pickup' });
      live(SSE_V2_EVENTS.TOOL_STARTED, {
        step: 1,
        callId: 'c2',
        toolId: 'close_ticket',
        name: 'close_ticket',
        args: {},
        execution: 'server'
      });
      live(SSE_V2_EVENTS.TOOL_COMPLETED, {
        step: 1,
        callId: 'c2',
        toolId: 'close_ticket',
        name: 'close_ticket',
        resultPreview: 'Closed.'
      });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'completed', content: 'Both closed.' },
        message: answerFields(turn),
        clientConnected: false
      });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(callIdsOf(messages.at(-1).activity), ['c1', 'c2']);
      assert.equal(messages.at(-1).model, 'gpt-4o', 'the answer names the model that wrote it');
    });
  });

  it("stores the model that wrote the answer next to the host's own fields", () => {
    assert.deepEqual(answerFields({ model: { id: 'gpt-4o' } }, { wake: { id: 'w' } }), {
      wake: { id: 'w' },
      model: 'gpt-4o'
    });
    assert.deepEqual(answerFields({ model: null }), {}, 'no model, no field');
    assert.deepEqual(
      answerFields({ model: { id: 'oa' } }, { model: 'app:summarizer/oa' }),
      { model: 'app:summarizer/oa' },
      'the label the inference API set stays'
    );
  });
});

describe('ChatHost: a turn that works until its goal is met', () => {
  it('runs under the autonomous limits', () => {
    assert.equal(limitOriginOf({ goalRun: true }), 'autonomous');
    assert.equal(limitOriginOf({ goalRun: true, user: { scheduledRun: true } }), 'autonomous');
    assert.equal(limitOriginOf({}), 'interactive');
    assert.equal(limitOriginOf({ user: { scheduledRun: true } }), 'unattended');
  });

  it('gets the tool rounds and the token budget of runs.autonomous, no wall clock in the loop', () => {
    const budgets = turnBudgets({
      limitOrigin: 'autonomous',
      limits: { maxToolRounds: 1000, maxTokensPerRun: 2_000_000, maxWallClockMinutes: 240 }
    });
    assert.deepEqual(budgets, { maxToolRounds: 1000, maxTokensPerRun: 2_000_000 });
    // An answer a person waits for has no token budget.
    assert.deepEqual(turnBudgets({ limitOrigin: 'interactive', limits: { maxToolRounds: 50 } }), {
      maxToolRounds: 50
    });
  });

  it('continues its run after an approval with what the run spent so far', () => {
    const limits = { maxToolRounds: 1000, maxTokensPerRun: 1000 };
    const continued = turnBudgets({
      limitOrigin: 'autonomous',
      limits,
      carriedUsage: { promptTokens: 400, completionTokens: 200, totalTokens: 600 }
    });
    assert.equal(continued.maxTokensPerRun, 1000);
    assert.equal(continued.spentTokens, 600);
    const spent = turnBudgets({
      limitOrigin: 'autonomous',
      limits,
      carriedUsage: { promptTokens: 900, completionTokens: 300 }
    });
    assert.equal(spent.spentTokens, 1200);
    assert.equal(turnBudgets({ limitOrigin: 'autonomous', limits }).spentTokens, undefined);
  });
});

describe('ChatHost: compaction checkpoints of the turn', () => {
  it('keeps them for a kept chat only, filed under the chat owner', () => {
    const host = new ChatHost(new ChatService({ runTool: async () => ({}) }));
    const turn = persist => ({
      runId: 'chat_1',
      chatId: 'chat-a',
      controller: new AbortController(),
      user: { id: 'ada' },
      refs: { chatId: 'chat-a' },
      persist
    });
    const start = { messages: [] };
    const kept = host._loopInputs(turn({ ownerId: 'pseudo-7' }), start);
    assert.equal(kept.persistChat, true);
    assert.equal(kept.refs.chatOwnerId, 'pseudo-7');
    assert.equal(kept.refs.userId, 'ada');
    assert.equal(host._loopInputs(turn({ temporary: true }), start).persistChat, false);
    assert.equal(host._loopInputs(turn(null), start).persistChat, false);
  });

  it('gives a turn sent without earlier turns nothing of their checkpoints', () => {
    const host = new ChatHost(new ChatService({ runTool: async () => ({}) }));
    const turn = historyIncluded => ({
      runId: 'chat_1',
      chatId: 'chat-a',
      controller: new AbortController(),
      user: { id: 'ada' },
      refs: { chatId: 'chat-a' },
      persist: { ownerId: 'ada' },
      historyIncluded
    });
    const start = { messages: [] };
    assert.equal(host._loopInputs(turn(false), start).chatHistory, false);
    assert.equal(host._loopInputs(turn(false), start).persistChat, true, 'its own are kept');
    assert.equal(host._loopInputs(turn(true), start).chatHistory, true);
  });
});
