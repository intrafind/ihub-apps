// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A blocking sub-agent on the real run service, chat preparation, agent loop,
 * tool runner, chat store and artifact store; only the model is scripted
 * (`helpers/appRunEnv.js`).
 *
 * - the child gets only the parent's trusted reads, never `delegate`;
 * - it is a `subagent` run of the ledger under its parent, in a hidden chat
 *   that holds its task and report;
 * - its report is stored in the parent chat, also when it failed or was stopped;
 * - a parent that is itself a sub-agent is refused by the service;
 * - the tool is offered only with the feature on and a delegation level that
 *   offers sub-agents, and shows as a `delegate` row.
 *
 * Run: node --test server/tests/delegation/delegateRun.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import { startAppRunEnv } from '../helpers/appRunEnv.js';
import { turn } from '../helpers/scriptedModel.js';
import { RunService, RUN_REFUSAL_CODES } from '../../services/run/RunService.js';
import { createRunContext, withToolGrant } from '../../services/run/RunContext.js';
import {
  ChildHost,
  _resetDelegationState,
  childChatIdOf,
  childOutcomeOf,
  childRunIdOf,
  delegate,
  runningSubAgentsOf
} from '../../services/delegation/childRun.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { resolveChatOwner } from '../../services/chat/chatOwner.js';
import { getArtifactRepository } from '../../services/artifacts/ArtifactRepository.js';
import { getToolsForApp } from '../../services/tools/appTools.js';
import { startedDisplayOf } from '../../utils/toolDisplay.js';
import { chatToolSeam } from '../../services/chat/chatSeams.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { ToolRunner } from '../../services/run/ToolRunner.js';
import {
  RunStreamEmitter,
  bindStreamRun,
  observeEmittedEnvelopes,
  unbindStreamRun
} from '../../services/loop/RunStream.js';
import interactionService from '../../services/loop/InteractionService.js';
import { getAgentRepository } from '../../services/agents/AgentRepository.js';

const TASK = 'Look up the record claims-2024 and report what it says about open claims.';
const REPORT = [
  '## Findings',
  'Two claims are open.',
  '## Evidence',
  'Record claims-2024.',
  '## Open questions',
  'None.',
  '## Not done',
  'Nothing.'
].join('\n\n');

let env;
let service;
let user;
let app;
let parentChatId = 0;

before(async () => {
  env = await startAppRunEnv({ features: { subAgents: true } });
  service = new RunService({ chatService: env.chatService });
  user = env.user('u1', ['users']);
  app = env.configCache.getApps().data.find(entry => entry.id === 'specialist');
});

after(async () => {
  await env?.stop();
});

beforeEach(() => {
  env.reset();
  _resetDelegationState();
});

/** A stored chat of the user, and the run of one of its turns. */
async function parentTurn({ grant = ['lookup', 'dangerous', 'ask_user', 'delegate'] } = {}) {
  parentChatId += 1;
  const chatId = `parent-chat-${parentChatId}`;
  const owner = await resolveChatOwner(user);
  await getChatRepository().ensureChat({ chatId, ownerId: owner.id, appId: app.id });
  const runId = `chat-run-${parentChatId}`;
  const run = withToolGrant(createRunContext({ principal: user }), grant, { runId });
  return { chatId, run, runId };
}

const callDelegate = ({ chatId, run, runId }, args = {}, options = {}) =>
  delegate(
    { task: TASK, appConfig: app, chatId, language: 'en', ...args },
    { run, idempotencyKey: `${runId}:call-1`, ...options },
    { runService: service }
  );

const toolNames = (model, index) =>
  (model.requests[index].body.tools || []).map(tool => tool.function.name);

describe('a blocking sub-agent', () => {
  it('reads with the parent tools it may use and reports to the parent chat', async t => {
    const model = env.script(t, [
      turn.toolCalls([{ name: 'lookup', args: { key: 'claims-2024' } }]),
      turn.text(REPORT)
    ]);
    const parent = await parentTurn();
    const result = await callDelegate(parent);

    // Only the parent's trusted reads: no `secret` (the parent lacks it), no
    // question to a person, no sub-agent of its own.
    const offered = toolNames(model, 0);
    assert.ok(offered.includes('lookup'), offered.join(', '));
    for (const name of ['secret', 'ask_user', 'delegate']) {
      assert.ok(!offered.includes(name), `${name} is not offered`);
    }
    // A focused system prompt and the task, not the app's prompt.
    const [system, first] = model.requests[0].body.messages;
    assert.match(system.content, /You are a sub-agent/);
    assert.match(first.content, /Look up the record claims-2024/);

    assert.equal(typeof result, 'string');
    assert.match(result, /origin="child_report"/);
    assert.match(result, /state="completed"/);
    assert.match(result, /Two claims are open/);

    const childRunId = childRunIdOf(parent.runId, 'call-1');
    const start = env.ledger.find(
      event =>
        event.type === RUN_LOG_EVENTS.RUN_START && (event.runId ?? event.data?.runId) === childRunId
    );
    assert.ok(start, 'the child is a run of the ledger');

    const repository = getChatRepository();
    const hidden = await repository.getChat(childChatIdOf(childRunId));
    assert.equal(hidden.kind, 'delegate');
    assert.equal(hidden.parentChatId, parent.chatId);
    const { messages } = await repository.getMessages(hidden.id);
    assert.deepEqual(
      messages.map(message => message.role),
      ['user', 'assistant']
    );
    const parentChat = await repository.getChat(parent.chatId);
    assert.deepEqual(parentChat.delegateChatIds, [hidden.id]);

    const artifacts = await getArtifactRepository().list({ type: 'chat', id: parent.chatId });
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0].mimeType, 'text/markdown');
    assert.match(result, new RegExp(`report="${artifacts[0].id}"`));
    // What the answer may name as its basis: the sub-agent, by kind only.
    assert.ok(childOutcomeOf(childRunId).basis.knowledgeSources.includes('subagent'));
  });

  it('is refused as the result of the call while its agent is paused', async t => {
    const model = env.script(t, []);
    const agents = getAgentRepository();
    const agent = await agents.create({
      owner: user,
      content: { name: 'Paused', goal: 'Look things up' }
    });
    const features = env.configCache.getFeatures();
    env.configCache.setCacheEntry('config/features.json', { ...features, agents: true });
    t.after(() => env.configCache.setCacheEntry('config/features.json', features));
    const parent = await parentTurn();
    const run = withToolGrant(
      createRunContext({
        principal: { ...user, permissions: { ...user.permissions, agents: true } },
        agentId: agent.id
      }),
      ['lookup', 'delegate'],
      { runId: parent.runId }
    );
    await agents.setPause(agent.id, { reason: 'Wrong answers' }, { actor: user });
    const result = await callDelegate({ ...parent, run });
    assert.equal(result.code, 'AGENT_PAUSED');
    assert.match(result.error, /Wrong answers/);
    assert.equal(model.requests.length, 0);
  });

  it('stores a complete report for a child that failed', async t => {
    env.script(t, [turn.error(400, '{"error":{"message":"bad request"}}')]);
    const parent = await parentTurn();
    const result = await callDelegate(parent);
    assert.match(result, /state="failed"/);
    const [artifact] = await getArtifactRepository().list({ type: 'chat', id: parent.chatId });
    const stored = await getArtifactRepository().get(
      { type: 'chat', id: parent.chatId },
      artifact.id
    );
    const text = Buffer.from(stored.data, 'base64').toString('utf8');
    for (const section of ['Findings', 'Evidence', 'Open questions', 'Not done']) {
      assert.match(text, new RegExp(`## ${section}`));
    }
    assert.match(text, /failed before it finished/);
  });

  it('stops with its parent and stores a report that says so', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const controller = new AbortController();
    const pending = callDelegate(parent, {}, { signal: controller.signal });
    await model.waitForCall(1);
    controller.abort();
    const result = await pending;
    assert.match(result, /state="stopped"/);
    assert.match(result, /was stopped before it finished/);
  });

  it('cuts the summary at maxOutputChars and keeps the full report', async t => {
    const long = `${REPORT}\n\n${'More findings. '.repeat(40)}`;
    env.script(t, [turn.text(long)]);
    const platform = env.configCache.getPlatform();
    t.mock.method(env.configCache, 'getPlatform', () => ({
      ...platform,
      runs: { ...platform.runs, subAgents: { ...platform.runs?.subAgents, maxOutputChars: 200 } }
    }));
    const parent = await parentTurn();
    const result = await callDelegate(parent);
    assert.match(result, /cut="true"/);
    const [artifact] = await getArtifactRepository().list({ type: 'chat', id: parent.chatId });
    const stored = await getArtifactRepository().get(
      { type: 'chat', id: parent.chatId },
      artifact.id
    );
    assert.ok(Buffer.from(stored.data, 'base64').toString('utf8').includes(long.trim()));
  });

  it('asks the person in the parent chat while the parent answer streams', async t => {
    const model = env.script(t, [
      turn.toolCalls([
        { name: 'ask_user', args: { question: 'Which year should I look at?', input_type: 'text' } }
      ]),
      turn.text(REPORT)
    ]);
    const parent = await parentTurn();
    const frames = [];
    const stopObserving = observeEmittedEnvelopes((envelope, streamId) => {
      if (streamId === parent.chatId) frames.push(envelope);
    });
    bindStreamRun(
      parent.chatId,
      parent.runId,
      new RunStreamEmitter({ streamId: parent.chatId, runId: parent.runId })
    );
    t.after(() => {
      stopObserving();
      unbindStreamRun(parent.chatId, parent.runId);
    });

    const pending = callDelegate(parent);
    const end = Date.now() + 5000;
    let raised = null;
    while (!raised && Date.now() < end) {
      raised = frames.find(frame => frame.type === SSE_V2_EVENTS.INTERACTION_RAISED);
      if (!raised) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(raised, 'the card is shown in the parent chat');
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    const { interaction } = raised.data;
    assert.equal(raised.runId, childRunId);
    assert.equal(interaction.runId, childRunId);
    assert.equal(interaction.source.surfaceChatId, parent.chatId);
    assert.equal(interaction.source.subAgent.parentRunId, parent.runId);
    assert.ok(toolNames(model, 0).includes('ask_user'), 'the child may ask');
    assert.match(model.requests[0].body.messages[0].content, /Ask the user with ask_user/);

    await interactionService.answer(interaction.id, { value: '2024' }, { channel: 'chat' });
    const result = await pending;
    assert.match(result, /state="completed"/);
    const toolMessage = model.requests[1].body.messages.find(message => message.role === 'tool');
    assert.deepEqual(JSON.parse(toolMessage.content), { status: 'answered', answer: '2024' });
    const types = frames.filter(frame => frame.runId === childRunId).map(frame => frame.type);
    assert.deepEqual(types, [
      SSE_V2_EVENTS.RUN_STARTED,
      SSE_V2_EVENTS.INTERACTION_RAISED,
      SSE_V2_EVENTS.RUN_PAUSED,
      SSE_V2_EVENTS.RUN_RESUMED,
      SSE_V2_EVENTS.RUN_ENDED
    ]);
  });

  it('is refused by the service when the parent is itself a sub-agent', async () => {
    const parent = withToolGrant(createRunContext({ principal: user, depth: 1 }), ['lookup'], {
      runId: 'subagent-parent'
    });
    const result = await service.spawnChild(
      parent,
      { runId: 'subagent-child', app, brief: { task: TASK }, chatId: 'c' },
      new ChildHost()
    );
    assert.equal(result.status, 'error');
    assert.equal(result.error.code, RUN_REFUSAL_CODES.DELEGATION_DEPTH_EXCEEDED);
  });
});

describe('the delegate tool', () => {
  const offered = async (appConfig, context = { user, chatId: 'chat-1', offersDelegation: true }) =>
    (await getToolsForApp(appConfig, 'en', context)).map(tool => tool.id);

  it('is offered to a chat of an app that delegates, and not without a chat', async () => {
    assert.ok((await offered(app)).includes('delegate'));
    assert.ok(!(await offered(app, { user, offersDelegation: true })).includes('delegate'));
  });

  it('is not offered to an MCP, A2A or scheduled run of the app, which has a chat id too', async () => {
    // `RunService._runApp` mints an `agent:` chat id; only a person's chat
    // turn (`chatTurnStart.js`) offers delegation.
    assert.ok(
      !(await offered(app, { user, chatId: 'agent:no-run:1a2b3c4d' })).includes('delegate')
    );
    assert.ok(!(await offered(app, { user, chatId: 'chat-1' })).includes('delegate'));
  });

  it('is not offered with the delegation level off, or with the feature off', async t => {
    assert.ok(!(await offered({ ...app, delegation: 'off' })).includes('delegate'));
    const features = env.configCache.getFeatures();
    const before = features.subAgents;
    features.subAgents = false;
    t.after(() => {
      features.subAgents = before;
    });
    assert.ok(!(await offered(app)).includes('delegate'));
  });

  it('shows as a delegate row; a tool an admin named the same does not', async () => {
    const tools = await getToolsForApp(app, 'en', {
      user,
      chatId: 'chat-1',
      offersDelegation: true
    });
    const tool = tools.find(entry => entry.id === 'delegate');
    assert.equal(startedDisplayOf(tool).activityKind, 'delegate');
    assert.equal(startedDisplayOf({ id: 'delegate', name: 'x' }).activityKind, 'tool');
  });

  it('names the child it starts on tool/started, by the id the call gives it', async () => {
    const tools = await getToolsForApp(app, 'en', {
      user,
      chatId: 'chat-1',
      offersDelegation: true
    });
    const toolDef = tools.find(entry => entry.id === 'delegate');
    const frames = [];
    const seam = chatToolSeam({
      chatId: 'chat-1',
      buildLogData: () => ({}),
      logInteraction: () => {}
    });
    const ctx = {
      runId: 'chat-run-x',
      iteration: 0,
      meta: { stream: { emit: (type, data) => frames.push({ type, data }) } }
    };
    seam.preTool(ctx, {
      call: { id: 'call-7' },
      toolDef,
      toolId: 'delegate',
      name: 'delegate',
      args: { task: TASK }
    });
    const started = frames.find(frame => frame.type === SSE_V2_EVENTS.TOOL_STARTED);
    assert.equal(started.data.activityKind, 'delegate');
    assert.deepEqual(started.data.child, {
      runId: childRunIdOf('chat-run-x', 'call-7'),
      title: TASK,
      state: 'running'
    });
  });

  it('gets the run of its call from the tool runner; no other tool does', async () => {
    const seen = [];
    const runner = new ToolRunner({
      runTool: async (toolId, _params, options) => {
        seen.push({ toolId, run: options.run });
        return { ok: true };
      }
    });
    const tools = await getToolsForApp(app, 'en', {
      user,
      chatId: 'chat-1',
      offersDelegation: true
    });
    const delegateDef = tools.find(entry => entry.id === 'delegate');
    const lookupDef = tools.find(entry => entry.id === 'lookup');
    const run = withToolGrant(createRunContext({ principal: user }), ['delegate', 'lookup'], {
      runId: 'chat-run-runner'
    });
    for (const toolDef of [delegateDef, lookupDef]) {
      await runner.execute(null, {
        toolId: toolDef.id,
        toolDef,
        args: { task: TASK, run: 'forged' },
        toolContext: { origin: 'chat', approval: 'caller', run }
      });
    }
    assert.equal(seen[0].run, run);
    assert.equal(seen[1].run, undefined);
  });
});

describe('where a sub-agent stands, for the chat and the Activity page', () => {
  const REPORT_WITH_QUESTIONS = REPORT.replace(
    'None.',
    '- Which year counts?\n- Are closed claims needed too?'
  );

  /** The `tool/completed` frame the chat's tool seam sends for a `delegate` call. */
  async function completedFrame(runId, callId, rawResult) {
    const tools = await getToolsForApp(app, 'en', {
      user,
      chatId: 'chat-1',
      offersDelegation: true
    });
    const toolDef = tools.find(entry => entry.id === 'delegate');
    const frames = [];
    const seam = chatToolSeam({
      chatId: 'chat-1',
      buildLogData: () => ({}),
      logInteraction: () => {}
    });
    const ctx = {
      runId,
      iteration: 0,
      meta: { stream: { emit: (type, data) => frames.push({ type, data }) } }
    };
    await seam.postTool(
      ctx,
      { call: { id: callId }, toolDef, toolId: 'delegate', name: 'delegate', args: { task: TASK } },
      { rawResult, message: { content: String(rawResult) }, durationMs: 5 }
    );
    return frames.find(frame => frame.type === SSE_V2_EVENTS.TOOL_COMPLETED);
  }

  it('records how it ended: on its hidden chat and on tool/completed', async t => {
    env.script(t, [turn.text(REPORT_WITH_QUESTIONS)]);
    const parent = await parentTurn();
    const result = await callDelegate(parent);
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    const [report] = await getArtifactRepository().list({ type: 'chat', id: parent.chatId });

    const hidden = await getChatRepository().getChat(childChatIdOf(childRunId));
    assert.equal(hidden.delegate.runId, childRunId);
    assert.equal(hidden.delegate.parentRunId, parent.runId);
    assert.equal(hidden.delegate.state, 'completed');
    assert.equal(hidden.delegate.reportId, report.id);
    assert.equal(hidden.delegate.openQuestions, 2);
    assert.ok(hidden.delegate.endedAt);
    assert.deepEqual(runningSubAgentsOf(parent.runId), [], 'no longer working');

    const frame = await completedFrame(parent.runId, 'call-1', result);
    const { tokens, ...child } = frame.data.child;
    assert.ok(tokens.inputTokens > 0 && tokens.outputTokens > 0, 'what its model calls used');
    // The same calls, on its hidden chat and in the parent chat's total.
    assert.deepEqual(hidden.tokenUsage.answers, { ...tokens, toolCalls: 0 });
    await getChatRepository().writeTokenUsage(parent.chatId);
    const { tokenUsage } = await getChatRepository().getChat(parent.chatId);
    assert.deepEqual(tokenUsage.subAgents, { ...tokens, toolCalls: 0, count: 1 });
    assert.deepEqual(child, {
      runId: childRunId,
      title: TASK,
      state: 'completed',
      report: { id: report.id, name: report.name, mimeType: 'text/markdown' },
      openQuestions: 2
    });
  });

  it('ends the record of a sub-agent whose final record could not be written', async t => {
    env.script(t, [turn.text(REPORT)]);
    const repository = getChatRepository();
    const original = repository.recordDelegate.bind(repository);
    let writes = 0;
    repository.recordDelegate = async (chatId, delegate) => {
      writes += 1;
      if (delegate.state === 'completed') throw new Error('storage is gone');
      return original(chatId, delegate);
    };
    t.after(() => {
      repository.recordDelegate = original;
    });
    const parent = await parentTurn();
    await callDelegate(parent);
    const hidden = await repository.getChat(childChatIdOf(childRunIdOf(parent.runId, 'call-1')));
    assert.equal(writes, 3, 'running, the failed final write, and its end');
    assert.equal(hidden.delegate.state, 'failed');
    assert.ok(hidden.delegate.endedAt);
  });

  it('says why a call started no sub-agent, with the title the chat shows', async () => {
    const parent = await parentTurn();
    const result = await callDelegate(parent, { task: 'too short' });
    assert.equal(result.code, 'DELEGATION_BRIEF_REJECTED');
    const frame = await completedFrame(parent.runId, 'call-1', result);
    assert.equal(frame.data.child.state, 'refused');
    assert.equal(frame.data.child.refusal.code, 'DELEGATION_BRIEF_REJECTED');
    assert.match(frame.data.child.refusal.title, /\S/);
    assert.equal(childOutcomeOf(childRunIdOf(parent.runId, 'call-1')).state, 'refused');
  });

  it('a call whose outcome this process does not know ended failed', async () => {
    const frame = await completedFrame('chat-run-unknown', 'call-9', 'x');
    assert.equal(frame.data.child.state, 'failed');
  });
});
