// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A sub-agent works with the tools of its parent's chat (`assemble/fromBrief.js`),
 * on the real run service, chat preparation, agent loop and tool runner; only
 * the model is scripted (`helpers/appRunEnv.js`):
 *
 * - it searches the project the chat is in;
 * - it calls a read of an MCP server, without asking;
 * - a write of a connected system waits for the person, and is not offered
 *   where nobody can be asked;
 * - a tool switched off in the chat is off for it;
 * - with too many tools it finds them with tool search, only the ones it may use.
 *
 * Run: node --test server/tests/delegation/childTools.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import { app as appOf, startAppRunEnv } from '../helpers/appRunEnv.js';
import { fixtureTool } from '../helpers/integrationToolFixture.js';
import { turn } from '../helpers/scriptedModel.js';
import { RunService } from '../../services/run/RunService.js';
import { createRunContext, withToolGrant } from '../../services/run/RunContext.js';
import { _resetDelegationState, delegate } from '../../services/delegation/childRun.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { resolveChatOwner } from '../../services/chat/chatOwner.js';
import { getProjectRepository } from '../../services/projects/ProjectRepository.js';
import interactionService from '../../services/loop/InteractionService.js';
import {
  RunStreamEmitter,
  bindStreamRun,
  observeEmittedEnvelopes,
  unbindStreamRun
} from '../../services/loop/RunStream.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';

const TASK = 'Find the open points of the customer Example Ltd and report each with its source.';
const REPORT = ['## Findings', 'Done.', '## Evidence', 'None.', '## Not done', 'Nothing.'].join(
  '\n\n'
);

const calls = { crm_find: [], crm_note: [] };
const LONG = 'A long description that takes room in the request. '.repeat(60);
const MANY = Array.from({ length: 12 }, (_, i) => `many_${i}`);

let env;
let service;
let user;
let chatNumber = 0;

before(async () => {
  env = await startAppRunEnv({
    features: { subAgents: true, projects: true, userProjects: true, toolSearch: true },
    tools: [
      fixtureTool('crm_find', {
        description: 'Find a customer',
        sideEffect: 'unknown',
        extras: { _mcp: { serverId: 'crm', annotations: { readOnlyHint: true } } },
        run: args => {
          calls.crm_find.push(args);
          return { open: ['invoice 12'] };
        }
      }),
      fixtureTool('crm_note', {
        description: 'Add a note to a customer',
        sideEffect: 'write',
        run: args => {
          calls.crm_note.push(args);
          return { added: true };
        }
      }),
      ...MANY.map(id =>
        fixtureTool(id, {
          description: `${id === 'many_7' ? 'Exchange rates' : 'Records'}. ${LONG}`
        })
      ),
      fixtureTool('many_write', {
        description: `Changes exchange rates. ${LONG}`,
        sideEffect: 'write'
      })
    ],
    apps: [
      appOf('desk', {
        delegation: 'normal',
        features: { projects: true },
        integrations: { lookup: {}, crm_find: {}, crm_note: {} }
      }),
      appOf('big', {
        toolSearch: { maxToolTokens: 1000 },
        delegation: 'normal',
        integrations: Object.fromEntries([...MANY, 'many_write'].map(id => [id, {}]))
      })
    ]
  });
  service = new RunService({ chatService: env.chatService });
  user = env.user('u1', ['everything']);
  user.permissions.projects = true;
});

after(async () => {
  await env?.stop();
});

beforeEach(() => {
  env.reset();
  _resetDelegationState();
  for (const list of Object.values(calls)) list.length = 0;
});

const appById = id => env.configCache.getApps().data.find(entry => entry.id === id);

async function parentTurn(appId, grant) {
  chatNumber += 1;
  const chatId = `tools-parent-chat-${chatNumber}`;
  const owner = await resolveChatOwner(user);
  await getChatRepository().ensureChat({ chatId, ownerId: owner.id, appId });
  const runId = `tools-chat-run-${chatNumber}`;
  return {
    chatId,
    runId,
    run: withToolGrant(createRunContext({ principal: user }), grant, { runId })
  };
}

const callDelegate = ({ chatId, run, runId }, args) =>
  delegate(
    { task: TASK, chatId, language: 'en', user, ...args },
    { run, idempotencyKey: `${runId}:call-1` },
    { runService: service }
  );

/** The parent's answer streams in its chat: a person can be asked. */
function streaming(t, parent) {
  const frames = [];
  const stop = observeEmittedEnvelopes((envelope, streamId) => {
    if (streamId === parent.chatId) frames.push(envelope);
  });
  bindStreamRun(
    parent.chatId,
    parent.runId,
    new RunStreamEmitter({ streamId: parent.chatId, runId: parent.runId })
  );
  t.after(() => {
    stop();
    unbindStreamRun(parent.chatId, parent.runId);
  });
  return frames;
}

async function cardOf(frames) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const raised = frames.find(frame => frame.type === SSE_V2_EVENTS.INTERACTION_RAISED);
    if (raised) return raised.data.interaction;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('no card was shown');
}

const offeredTo = (model, index = 0) =>
  (model.requests[index].body.tools || []).map(tool => tool.function.name);

const toolResults = (model, index) =>
  model.requests[index].body.messages.filter(message => message.role === 'tool');

describe('the tools of a sub-agent', () => {
  it('search the project the chat is in', async t => {
    const owner = await resolveChatOwner(user);
    const project = await getProjectRepository().createUser({
      owner: { id: owner.id, name: 'u1' },
      content: { name: 'Example Ltd', knowledgeMode: 'tools' }
    });
    assert.ok(project?.id);
    const model = env.script(t, [
      turn.toolCalls([{ name: 'knowledge_search', args: { query: 'open points' } }]),
      turn.text(REPORT)
    ]);
    const parent = await parentTurn('desk', ['knowledge_search', 'knowledge_read', 'lookup']);
    // The app as the chat's turn uses it: in the project, with what was attached.
    const result = await callDelegate(parent, {
      appConfig: { ...appById('desk'), _projectId: project.id }
    });
    assert.match(result, /state="completed"/);
    const offered = offeredTo(model);
    assert.ok(offered.includes('knowledge_search'), offered.join(', '));
    assert.ok(!offered.includes('knowledge_list'), 'the parent may not call it');
    const described = model.requests[0].body.tools.find(
      tool => tool.function.name === 'knowledge_search'
    );
    assert.match(described.function.description, /Example Ltd/);
    assert.doesNotMatch(toolResults(model, 1)[0].content, /not available|refused|error/i);
  });

  it('read from an MCP server without asking, and never write where nobody can be asked', async t => {
    const model = env.script(t, [
      turn.toolCalls([{ name: 'crm_find', args: { name: 'Example Ltd' } }]),
      turn.text(REPORT)
    ]);
    const parent = await parentTurn('desk', ['lookup', 'crm_find', 'crm_note']);
    await callDelegate(parent, { appConfig: appById('desk') });
    assert.deepEqual(offeredTo(model).sort(), ['crm_find', 'lookup']);
    assert.equal(calls.crm_find.length, 1);
    assert.match(toolResults(model, 1)[0].content, /invoice 12/);
    assert.match(model.requests[0].body.messages[0].content, /You can only read/);
  });

  for (const [decision, runs] of [
    ['approve', 1],
    ['reject', 0]
  ]) {
    it(`change something only after the person chose: ${decision}`, async t => {
      const model = env.script(t, [
        turn.toolCalls([{ name: 'crm_note', args: {} }]),
        turn.text(REPORT)
      ]);
      const parent = await parentTurn('desk', ['lookup', 'crm_find', 'crm_note']);
      const frames = streaming(t, parent);
      const pending = callDelegate(parent, { appConfig: appById('desk') });
      const card = await cardOf(frames);
      assert.equal(card.kind, 'approval');
      assert.equal(card.source.subAgent.mayChange, true);
      assert.equal(calls.crm_note.length, 0, 'nothing ran before the answer');
      await interactionService.answer(
        card.id,
        { decision, reason: 'My choice' },
        { channel: 'chat' }
      );
      assert.match(await pending, /state="completed"/);
      assert.equal(calls.crm_note.length, runs);
      const [system] = model.requests[0].body.messages;
      assert.match(system.content, /only\s+when the task asks for exactly that/);
      assert.doesNotMatch(system.content, /You can only read/);
    });
  }

  it('leave out what the person switched off in the chat', async t => {
    const model = env.script(t, [turn.text(REPORT)]);
    const parent = await parentTurn('desk', ['lookup', 'crm_find']);
    await callDelegate(parent, {
      appConfig: appById('desk'),
      chatToolSelection: { enabledTools: ['crm_find'], websearchEnabled: false }
    });
    assert.deepEqual(offeredTo(model), ['crm_find']);
  });

  it('are found with tool search when they are many, and only the ones it may use', async t => {
    const model = env.script(t, [
      turn.toolCalls([{ name: 'search_tools', args: { query: 'exchange rates' } }]),
      turn.toolCalls([{ name: 'many_7', args: {} }]),
      turn.text(REPORT)
    ]);
    const parent = await parentTurn('big', [...MANY, 'many_write', 'search_tools']);
    await callDelegate(parent, { appConfig: appById('big') });
    assert.ok(offeredTo(model, 0).includes('search_tools'), offeredTo(model, 0).join(', '));
    assert.ok(!offeredTo(model, 0).includes('many_7'));
    assert.ok(offeredTo(model, 1).includes('many_7'));
    assert.match(toolResults(model, 2).at(-1).content, /many_7/);
    assert.doesNotMatch(JSON.stringify(model.requests[0].body.messages), /many_write/);
  });
});
