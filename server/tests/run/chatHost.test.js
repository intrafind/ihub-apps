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
import { fileURLToPath } from 'node:url';
import { ChatHost, loopStartOf } from '../../services/run/hosts/ChatHost.js';
import { pausedTurnTranscript } from '../../services/chat/chatToolApproval.js';
import { CONTEXT_WRAP_UP_NUDGE } from '../../services/loop/nudges.js';
import ChatService from '../../services/chat/ChatService.js';
import { chatApprovalOptions } from '../../services/chat/chatSeams.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { hashPayload } from '../../services/loop/RunLog.js';
import { RESUME_CODES, RUN_AGAIN_CODES } from '../../services/run/jobs/resume.js';

const run = promisify(execFile);
const HOST = fileURLToPath(new URL('../../services/run/hosts/ChatHost.js', import.meta.url));
const SERVICE = fileURLToPath(new URL('../../services/chat/ChatService.js', import.meta.url));
const RUN_SERVICE = fileURLToPath(new URL('../../services/run/RunService.js', import.meta.url));

/** Load `first` in a fresh process and report what both modules export. */
async function loadFirst(first) {
  const script = [
    `await import(${JSON.stringify(first)});`,
    `const host = await import(${JSON.stringify(HOST)});`,
    `const service = await import(${JSON.stringify(SERVICE)});`,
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
