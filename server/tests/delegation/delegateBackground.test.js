// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A sub-agent in the background (`delegate` with `background: true`) on the
 * real run service, chat store, artifact store and event queue; only the
 * model is scripted (`helpers/appRunEnv.js`):
 *
 * - the call returns at once; the child goes on and, when it ends, writes a
 *   `delegate.report` event of origin `child_report` to the parent chat's queue,
 *   tainted, one generation further, with the fields the server sets;
 * - it is refused with the switch off, for a user who may not have work go on
 *   without them, in a tainted run, outside a saved chat of the user's and past
 *   the wake limits;
 * - a child goes on when the parent's answer ends; one that is stopped (its
 *   Stop, the chat's deletion) brings no report back;
 * - the parent's tools list it, tell where it stands and stop it.
 *
 * Run: node --test server/tests/delegation/delegateBackground.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import { startAppRunEnv } from '../helpers/appRunEnv.js';
import { turn } from '../helpers/scriptedModel.js';
import { RunService } from '../../services/run/RunService.js';
import { createRunContext, markRunTainted, withToolGrant } from '../../services/run/RunContext.js';
import {
  _backgroundEnded,
  _resetDelegationState,
  childChatIdOf,
  childOutcomeOf,
  childRunIdOf,
  delegate
} from '../../services/delegation/childRun.js';
import {
  _resetBackground,
  backgroundOfChat,
  cancelBackground,
  stopBackgroundOfChat,
  stopBackgroundRun
} from '../../services/delegation/background.js';
import { adminSubAgentOf, describeSubAgents } from '../../services/delegation/adminDelegates.js';
import { runSubAgentTool } from '../../services/delegation/subAgentTools.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { getArtifactRepository } from '../../services/artifacts/ArtifactRepository.js';
import { resolveChatOwner } from '../../services/chat/chatOwner.js';
import {
  EVENT_SEAL_INFO,
  EventQueue,
  getEventQueue,
  setEventQueueForTests
} from '../../services/run/events/EventQueue.js';
import { createRecordSeal } from '../../services/run/jobs/jobSeal.js';
import { getToolsForApp } from '../../services/tools/appTools.js';

const TASK = 'Read every supplier contract of 2025 and report which ones end this year.';
const REPORT = [
  '## Findings',
  'Three contracts end this year.',
  '## Evidence',
  'The contracts folder.',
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
const allowed = { canUse: () => true };

before(async () => {
  env = await startAppRunEnv({
    features: { subAgents: true },
    platform: { runs: { chatJobs: true, subAgents: { background: true } } }
  });
  service = new RunService({ chatService: env.chatService });
  // The queue on the environment's storage, sealed with a test key.
  setEventQueueForTests(
    new EventQueue({
      seal: createRecordSeal({
        info: EVENT_SEAL_INFO,
        kinds: ['event', 'claim'],
        keySource: () => 'c4'.repeat(32)
      })
    })
  );
  user = env.user('u1', ['users']);
  app = env.configCache.getApps().data.find(entry => entry.id === 'specialist');
});

after(async () => {
  setEventQueueForTests(null);
  await env?.stop();
});

beforeEach(() => {
  env.reset();
  _resetDelegationState();
  _resetBackground();
});

/** A stored chat of the user, and the run of one of its turns. */
async function parentTurn({ generation = 0, temporary = false } = {}) {
  parentChatId += 1;
  const chatId = `bg-parent-chat-${parentChatId}`;
  const owner = await resolveChatOwner(user);
  await getChatRepository().ensureChat({
    chatId,
    ownerId: owner.id,
    appId: app.id,
    ...(temporary ? { temporary: true } : {})
  });
  const runId = `bg-chat-run-${parentChatId}`;
  const run = withToolGrant(
    createRunContext({ principal: user, generation, origin: generation ? 'followup' : 'person' }),
    ['lookup', 'delegate'],
    { runId }
  );
  return { chatId, run, runId, ownerId: owner.id };
}

const callDelegate = ({ chatId, run, runId }, args = {}, options = {}, deps = {}) =>
  delegate(
    { task: TASK, appConfig: app, chatId, language: 'en', user, background: true, ...args },
    { run, idempotencyKey: `${runId}:call-1`, ...options },
    { runService: service, background: allowed, ...deps }
  );

async function artifactsOf(chatId) {
  return getArtifactRepository().list({ type: 'chat', id: chatId });
}

async function reportsOf(chatId) {
  return (await getEventQueue().entries(chatId, { type: 'delegate.report' })).map(
    entry => entry.event
  );
}

describe('a sub-agent in the background', () => {
  it('returns at once, while its child still works', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    const result = await callDelegate(parent);
    assert.equal(typeof result, 'string');
    assert.match(result, /works in the background/);
    await model.waitForCall(1);
    assert.equal(childOutcomeOf(childRunId).state, 'background');
    assert.deepEqual(
      backgroundOfChat(parent.chatId).map(entry => entry.runId),
      [childRunId]
    );
    assert.deepEqual(await reportsOf(parent.chatId), []);
    // A repeat of the same call gets the same answer and starts no second child.
    assert.equal(await callDelegate(parent), result);
    cancelBackground(parent.chatId, childRunId);
    await _backgroundEnded(childRunId);
  });
});

describe('the limits of background sub-agents', () => {
  it('hold for calls of one step that run side by side', async t => {
    const subAgents = env.configCache.getPlatform().runs.subAgents;
    const before = subAgents.maxPerRun;
    subAgents.maxPerRun = 1;
    t.after(() => {
      subAgents.maxPerRun = before;
    });
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const results = await Promise.all(
      ['call-1', 'call-2', 'call-3'].map((callId, i) =>
        callDelegate(
          parent,
          { task: `${TASK} Part ${i + 1} of the work.` },
          { idempotencyKey: `${parent.runId}:${callId}` }
        )
      )
    );
    const started = results.filter(result => typeof result === 'string');
    assert.equal(started.length, 1, 'one child started');
    assert.deepEqual(
      results.filter(result => typeof result !== 'string').map(result => result.code),
      ['DELEGATION_LIMIT_REACHED', 'DELEGATION_LIMIT_REACHED']
    );
    await model.waitForCall(1);
    for (const entry of backgroundOfChat(parent.chatId)) {
      cancelBackground(parent.chatId, entry.runId);
      await _backgroundEnded(entry.runId);
    }
  });
});

describe('the report of a background sub-agent', () => {
  it('is an event of origin child_report, tainted, one generation further', async t => {
    env.script(t, [turn.text(REPORT)]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent);
    await _backgroundEnded(childRunId);

    const [event] = await reportsOf(parent.chatId);
    assert.ok(event, 'the report reached the parent chat');
    assert.equal(event.origin, 'child_report');
    assert.equal(event.taint, true);
    assert.equal(event.generation, 1);
    assert.equal(event.runId, parent.runId);
    assert.equal(event.ownerId, parent.ownerId);
    assert.equal(event.payload.fields.child, childRunId);
    assert.equal(event.payload.fields.state, 'completed');
    assert.equal(event.payload.fields.app, app.id);
    assert.equal(event.payload.fields.depth, '1');
    assert.ok(event.payload.fields.report, 'names the stored report');
    assert.match(event.payload.text, /Three contracts end this year/);
    assert.equal(event.payload.owner.id, String(user.id));

    const hidden = await getChatRepository().getChat(childChatIdOf(childRunId));
    assert.equal(hidden.delegate.background, true);
    assert.equal(hidden.delegate.state, 'completed');
    assert.deepEqual(backgroundOfChat(parent.chatId), []);
  });

  it('does not come back from a child that was stopped', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent);
    await model.waitForCall(1);
    assert.equal(cancelBackground(parent.chatId, childRunId), true);
    await _backgroundEnded(childRunId);
    assert.deepEqual(await reportsOf(parent.chatId), []);
    assert.equal(childOutcomeOf(childRunId).state, 'stopped');
  });

  it('goes on when the parent’s answer ends, and stops with the deletion of the chat', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const controller = new AbortController();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent, {}, { signal: controller.signal });
    await model.waitForCall(1);
    controller.abort();
    assert.equal(backgroundOfChat(parent.chatId).length, 1, 'the end of the answer stops nothing');
    assert.equal(stopBackgroundOfChat(parent.chatId), 1);
    await _backgroundEnded(childRunId);
    assert.deepEqual(await reportsOf(parent.chatId), []);
    assert.deepEqual(await artifactsOf(parent.chatId), [], 'no report outlives the chat');
    const { messages } = await getChatRepository().getMessages(childChatIdOf(childRunId));
    assert.equal(
      (messages || []).some(message => message.role === 'assistant'),
      false,
      'nothing is written into its own chat'
    );
  });

  it('stopped by its own Stop still keeps its report', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent);
    await model.waitForCall(1);
    assert.equal(cancelBackground(parent.chatId, childRunId), true);
    await _backgroundEnded(childRunId);
    assert.equal((await artifactsOf(parent.chatId)).length, 1);
  });

  it('stopped by an admin says so on its record, and the admin sees where it stands', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent);
    await model.waitForCall(1);

    const summary = {
      runId: childRunId,
      parentRunId: parent.runId,
      status: 'running',
      refs: { chatId: childChatIdOf(childRunId) }
    };
    const deps = { repository: getChatRepository() };
    const [running] = await describeSubAgents([summary], deps);
    assert.deepEqual(
      [running.state, running.background, running.actions],
      ['running', true, ['cancel']]
    );

    assert.equal(await stopBackgroundRun(childRunId, { admin: true }), true);
    await _backgroundEnded(childRunId);
    const hidden = await getChatRepository().getChat(childChatIdOf(childRunId));
    assert.equal(hidden.delegate.state, 'stopped');
    assert.equal(hidden.delegate.reason, 'stopped_by_admin');
    const [stopped] = await describeSubAgents([summary], deps);
    assert.deepEqual(
      [stopped.state, stopped.reason, stopped.actions],
      ['stopped', 'stopped_by_admin', []]
    );
    assert.equal(typeof stopped.endedAt, 'string');
    // What the admin gets holds nothing of the task or the report.
    assert.deepEqual(Object.keys(stopped).sort(), [
      'actions',
      'background',
      'endedAt',
      'parentRunId',
      'reason',
      'runId',
      'startedAt',
      'state',
      'tokens'
    ]);
    assert.equal(await stopBackgroundRun(childRunId), false, 'nothing runs any more');
  });

  it('stopped by its run id for the person it works for names the person', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent);
    await model.waitForCall(1);
    assert.equal(await stopBackgroundRun(childRunId), true);
    await _backgroundEnded(childRunId);
    const hidden = await getChatRepository().getChat(childChatIdOf(childRunId));
    assert.equal(hidden.delegate.reason, 'stopped_by_user');
  });

  it('without a record on its chat stands where its run stands', () => {
    const hidden = { id: 'sub-1', kind: 'delegate', parentChatId: 'chat-1' };
    const of = status => adminSubAgentOf({ runId: 'r1', status }, hidden).state;
    assert.deepEqual(
      [of('completed'), of('error'), of('aborted'), of('running')],
      ['completed', 'failed', 'stopped', 'running']
    );
  });
});

describe('a background call is refused', () => {
  const refusedFor = async (parent, args = {}, deps = {}) => {
    const result = await callDelegate(parent, args, {}, deps);
    assert.equal(typeof result, 'object', JSON.stringify(result));
    assert.equal(result.code, 'DELEGATION_LIMIT_REACHED');
    return result;
  };

  it('with the switch off', async t => {
    const platform = env.configCache.getPlatform();
    t.mock.method(env.configCache, 'getPlatform', () => ({
      ...platform,
      runs: { ...platform.runs, subAgents: { ...platform.runs?.subAgents, background: false } }
    }));
    const result = await refusedFor(await parentTurn());
    assert.match(result.error, /cannot work in the background here/);
  });

  it('for a user who may not have work continue without them', async () => {
    const result = await refusedFor(await parentTurn(), {}, { background: {} });
    assert.match(result.error, /cannot continue in the background for this user/);
  });

  it('in a run that read content from outside', async () => {
    const parent = await parentTurn();
    markRunTainted(parent.run);
    const result = await refusedFor(parent);
    assert.match(result.error, /read content from outside/);
  });

  it('outside a saved chat', async () => {
    const parent = await parentTurn({ temporary: true });
    const result = await refusedFor(parent);
    assert.match(result.error, /only continue in the background in a saved chat/);
    const unsaved = { ...(await parentTurn()), chatId: 'not-a-stored-chat' };
    await refusedFor(unsaved);
  });

  it('past the wake limits', async () => {
    const result = await refusedFor(await parentTurn({ generation: 3 }));
    assert.match(result.error, /as often as allowed/);
  });
});

describe('the tools that look after the sub-agents of a chat', () => {
  it('are offered with background sub-agents in a saved chat, and delegate takes background', async () => {
    const tools = await getToolsForApp(app, 'en', {
      user,
      chatId: 'chat-1',
      offersDelegation: true,
      offersFollowUps: true
    });
    const ids = tools.map(tool => tool.id);
    for (const id of ['delegate', 'list_sub_agents', 'check_sub_agent', 'cancel_sub_agent']) {
      assert.ok(ids.includes(id), id);
    }
    const delegateTool = tools.find(tool => tool.id === 'delegate');
    assert.ok(delegateTool.parameters.properties.background);

    const blocking = await getToolsForApp(app, 'en', {
      user,
      chatId: 'chat-1',
      offersDelegation: true
    });
    assert.ok(!blocking.some(tool => tool.id === 'list_sub_agents'));
    const plain = blocking.find(tool => tool.id === 'delegate');
    assert.equal(plain.parameters.properties.background, undefined);
  });

  it('list it, tell where it stands and stop it', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent);
    await model.waitForCall(1);
    const options = { run: parent.run };

    const list = await runSubAgentTool('list_sub_agents', { chatId: parent.chatId }, options);
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].id, childRunId);
    assert.equal(list.items[0].state, 'running');
    assert.equal(list.items[0].background, true);

    const check = await runSubAgentTool(
      'check_sub_agent',
      { chatId: parent.chatId, id: childRunId },
      options
    );
    assert.equal(check.state, 'running');

    const stopped = await runSubAgentTool(
      'cancel_sub_agent',
      { chatId: parent.chatId, id: childRunId },
      options
    );
    assert.deepEqual(stopped, { id: childRunId, state: 'stopped' });
    await _backgroundEnded(childRunId);
    const again = await runSubAgentTool(
      'cancel_sub_agent',
      { chatId: parent.chatId, id: childRunId },
      options
    );
    assert.equal(again.code, 'SUB_AGENT_NOT_FOUND');
  });

  it('tell that one no process runs has ended once its time limit is past', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    const childRunId = childRunIdOf(parent.runId, 'call-1');
    await callDelegate(parent);
    await model.waitForCall(1);
    cancelBackground(parent.chatId, childRunId);
    await _backgroundEnded(childRunId);
    // What a restart leaves behind: `running` on the record, started two days ago,
    // with no process that runs it and no end in the run log.
    await getChatRepository().recordDelegate(childChatIdOf(childRunId), {
      runId: childRunId,
      parentRunId: parent.runId,
      state: 'running',
      startedAt: new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString(),
      background: true
    });
    const runLog = { hasEnded: async () => false };

    const list = await runSubAgentTool(
      'list_sub_agents',
      { chatId: parent.chatId },
      { run: parent.run },
      { runLog }
    );
    assert.equal(list.items[0].state, 'stopped');
  });

  it('see nothing of a chat that is not the run principal’s', async () => {
    const parent = await parentTurn();
    const stranger = withToolGrant(
      createRunContext({ principal: env.user('u2', ['users']) }),
      ['delegate'],
      { runId: 'stranger-run' }
    );
    const result = await runSubAgentTool(
      'list_sub_agents',
      { chatId: parent.chatId },
      { run: stranger }
    );
    assert.equal(result.code, 'SUB_AGENT_NOT_FOUND');
  });
});
