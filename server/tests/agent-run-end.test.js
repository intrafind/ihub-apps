// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a run of an agent ends and what it finds of earlier chats (feature
 * `agents`): `finish_run` and its fallback, the notice of an end that needs
 * the user, `search_chats` and `read_chat` scoped to one agent and one
 * owner, and the offer of the tools to agent chats only.
 *
 * Run: node --test server/tests/agent-run-end.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agent-run-end-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../utils/authorization.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { getAgentChatIndex } = await import('../services/agents/agentChats.js');
const { getNotificationStore } = await import('../services/notifications/NotificationStore.js');
const { AgentChatTextIndex, getAgentChatTextIndex, chatTextOf } =
  await import('../services/agents/chatSearch.js');
const {
  normalizeEnd,
  fallbackEnd,
  settleAgentRun,
  peekRunEnd,
  rememberRunEnd,
  resetRunEnds,
  withdrawContinuation,
  LOST_CONTINUATION_ACTION
} = await import('../services/agents/agentRunEnd.js');
const { runAgentTool, agentToolsFor } = await import('../services/agents/agentTools.js');
const { getToolsForApp } = await import('../services/tools/appTools.js');
const { materializeAssistantTurn } = await import('../services/chat/chatMaterializer.js');
const { ToolRunner } = await import('../services/run/ToolRunner.js');
const { createRunContext, withToolGrant } = await import('../services/run/RunContext.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated'] };

let platform;

function principal(user) {
  return enhanceUserWithPermissions({ ...user, groups: [...user.groups] }, {}, platform);
}

async function newAgent(owner = ADA) {
  return getAgentRepository().create({
    owner,
    content: { name: 'Weekly report', goal: 'Summarise my week', tools: {}, mode: 'free' }
  });
}

async function agentChat(agent, owner, chatId, messages = []) {
  const repository = getChatRepository();
  const chat = await repository.ensureChat({
    chatId,
    ownerId: owner.id,
    identityMode: 'default',
    appId: agent.id,
    title: chatId
  });
  for (const message of messages) {
    await repository.appendMessage(chatId, { ts: new Date().toISOString(), ...message });
  }
  return repository.getChat(chat.id);
}

/** A queue that records the events created. */
function recordingQueue() {
  const created = [];
  return {
    created,
    available: true,
    create: async event => {
      const stored = { ...event, id: `event-${created.length + 1}` };
      created.push(stored);
      return stored;
    },
    entries: async chatId =>
      created.filter(event => event.chatId === chatId).map(event => ({ event })),
    pendingOfOwner: async ownerId => created.filter(event => event.ownerId === ownerId)
  };
}

before(async () => {
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  platform = { defaultLanguage: 'en', aiAcknowledgement: { enabled: false } };
  configCache.setCacheEntry('config/platform.json', platform);
  configCache.setCacheEntry('config/models.json', [
    { id: 'house-model', enabled: true, modelType: 'chat', default: true }
  ]);
});

after(async () => {
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  resetRunEnds();
  configCache.setCacheEntry('config/features.json', { agents: true });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: [], models: ['house-model'], agents: true }
        }
      }
    })
  );
});

describe('agent runs: the end state', () => {
  it('accepts the four end states and asks blocked and needs_attention for reason and action', () => {
    assert.equal(normalizeEnd({ endState: 'done', result: 'Sent' }).ok, true);
    assert.equal(normalizeEnd({ endState: 'no_change', result: 'Nothing new' }).ok, true);
    assert.equal(normalizeEnd({ endState: 'finished', result: 'x' }).ok, false);
    assert.equal(normalizeEnd({ endState: 'done', result: '  ' }).ok, false);
    assert.equal(normalizeEnd({ endState: 'blocked', result: 'No access' }).ok, false);
    const blocked = normalizeEnd({
      endState: 'blocked',
      result: 'No access to Jira',
      reason: 'missing_access',
      action: 'Connect Jira under Integrations.',
      open: ['Week 51 report', { text: 'Budget' }, '']
    });
    assert.deepEqual(blocked.end, {
      endState: 'blocked',
      result: 'No access to Jira',
      open: ['Week 51 report', 'Budget'],
      reason: 'missing_access',
      action: 'Connect Jira under Integrations.'
    });
  });

  it('falls back to an end state when the model names none, and to none after a stop', () => {
    assert.equal(fallbackEnd({ status: 'success', content: 'The report.' }).endState, 'done');
    assert.equal(fallbackEnd({ status: 'success', content: 'The report.' }).result, 'The report.');
    const failed = fallbackEnd({ status: 'error' });
    assert.equal(failed.endState, 'needs_attention');
    assert.ok(failed.reason && failed.action);
    assert.equal(fallbackEnd({ status: 'paused' }).reason, 'needs_input');
    assert.equal(fallbackEnd({ status: 'aborted' }), null);
  });

  it('records what finish_run named in the index, and tells the user when it needs them', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-blocked', [
      { role: 'user', content: 'Write the report' },
      { role: 'assistant', content: 'I cannot reach Jira.' }
    ]);
    const called = await runAgentTool(
      'finish_run',
      {
        user: principal(ADA),
        chatId: chat.id,
        endState: 'needs_attention',
        result: 'No access to Jira',
        reason: 'missing_access',
        action: 'Connect Jira.',
        open: ['Week 51 report']
      },
      { run: { runId: 'run-1' } }
    );
    assert.equal(called.recorded, true, JSON.stringify(called));
    assert.equal(peekRunEnd('run-1').endState, 'needs_attention');

    const queue = recordingQueue();
    const end = await settleAgentRun(
      {
        chat,
        runId: 'run-1',
        status: 'success',
        content: 'I cannot reach Jira.',
        repository: getChatRepository()
      },
      { queue, agentName: 'Weekly report', notificationDeps: { features: { notifications: true } } }
    );
    assert.equal(end.endState, 'needs_attention');
    assert.equal(peekRunEnd('run-1'), null);
    const entry = await getAgentChatIndex().get(agent.id, chat.id);
    assert.equal(entry.endState, 'needs_attention');
    assert.equal(entry.reason, 'missing_access');
    assert.equal(entry.action, 'Connect Jira.');
    assert.deepEqual(entry.openItems, ['Week 51 report']);
    assert.equal(queue.created.length, 1);
    assert.equal(queue.created[0].type, 'notice');
    assert.equal(queue.created[0].ownerId, ADA.id);
    assert.match(
      queue.created[0].payload.text,
      /Weekly report: needs your attention\. Connect Jira\./
    );
    // The notification center keeps it too, linked to the agent's chat, and
    // reading it there claims the queue event.
    const kept = (await getNotificationStore().listAll(ADA.id)).filter(
      item => item.source?.id === chat.id
    );
    assert.equal(kept.length, 1);
    assert.equal(kept[0].kind, 'notice');
    assert.equal(kept[0].link, `/agents/${agent.id}/chats/${chat.id}`);
    assert.equal(kept[0].params.noticeId, String(queue.created[0].id));
  });

  it('saves a to-do list with todo_write in an agent chat, and refuses a bad one', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-todo');
    const saved = await runAgentTool('todo_write', {
      user: principal(ADA),
      chatId: chat.id,
      items: [
        { text: 'Read the tickets', status: 'done' },
        { text: 'Write the summary', status: 'in_progress' }
      ]
    });
    assert.equal(saved.saved, true, JSON.stringify(saved));
    assert.equal(saved.open, 1);

    const bad = await runAgentTool('todo_write', {
      user: principal(ADA),
      chatId: chat.id,
      items: [{ text: 'Read', status: 'maybe' }]
    });
    assert.equal(bad.error, true);
    assert.equal(bad.code, 'INVALID');

    const elsewhere = await runAgentTool('todo_write', {
      user: principal(GRACE),
      chatId: chat.id,
      items: []
    });
    assert.equal(elsewhere.code, 'NOT_AVAILABLE');
  });

  it('files the notice of a pseudonymized chat under the person, never the pseudonym', async () => {
    const agent = await newAgent();
    const stored = await agentChat(agent, ADA, 'chat-pseudonym');
    const chat = { ...stored, ownerId: 'pseudo-ada', identityMode: 'pseudonymized' };
    const finish = runId =>
      runAgentTool(
        'finish_run',
        {
          user: principal(ADA),
          chatId: stored.id,
          endState: 'blocked',
          result: 'Stuck',
          reason: 'missing_access',
          action: 'Connect Jira.'
        },
        { run: { runId } }
      );
    const deps = () => ({
      queue: recordingQueue(),
      agentName: 'A',
      notificationDeps: { features: { notifications: true } }
    });
    const keptFor = async ownerId =>
      (await getNotificationStore().listAll(ownerId)).filter(item => item.source?.id === stored.id);

    // Without the person's id nobody can be told in the center.
    await finish('run-unknown');
    await settleAgentRun({ chat, runId: 'run-unknown' }, deps());
    assert.equal((await keptFor('pseudo-ada')).length, 0);
    assert.equal((await keptFor(ADA.id)).length, 0);

    await finish('run-known');
    const known = deps();
    await settleAgentRun({ chat, runId: 'run-known', personId: ADA.id }, known);
    assert.equal(known.queue.created[0].ownerId, 'pseudo-ada');
    const kept = await keptFor(ADA.id);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].params.queueOwnerId, 'pseudo-ada');
    assert.equal((await keptFor('pseudo-ada')).length, 0);
  });

  it('sends no notice for a watched turn, one per run, and marks a tainted run', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-notices');
    const finish = runId =>
      runAgentTool(
        'finish_run',
        {
          user: principal(ADA),
          chatId: chat.id,
          endState: 'blocked',
          result: 'Stuck',
          reason: 'missing_access',
          action: 'Connect Jira.'
        },
        { run: { runId } }
      );
    const queue = recordingQueue();

    await finish('run-watched');
    await settleAgentRun({ chat, runId: 'run-watched', watched: true }, { queue, agentName: 'A' });
    assert.equal(queue.created.length, 0);

    await finish('run-alone');
    await settleAgentRun({ chat, runId: 'run-alone', tainted: true }, { queue, agentName: 'A' });
    assert.equal(queue.created.length, 1);
    assert.equal(queue.created[0].origin, 'followup');
    assert.equal(queue.created[0].taint, true);
    assert.equal(queue.created[0].runId, 'run-alone');

    await finish('run-alone');
    await settleAgentRun({ chat, runId: 'run-alone' }, { queue, agentName: 'A' });
    assert.equal(queue.created.length, 1);
  });

  it('sends no notice when the goal goes on in a new run', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-continues');
    const queue = recordingQueue();
    rememberRunEnd('run-continues', {
      endState: 'needs_attention',
      result: 'The run reached its time limit before the goal was met.',
      open: ['30 suppliers'],
      reason: 'budget_time',
      action: 'Nothing yet: the agent goes on in a new run of this chat.',
      continues: true
    });
    const end = await settleAgentRun({ chat, runId: 'run-continues' }, { queue, agentName: 'A' });
    assert.equal(end.reason, 'budget_time');
    assert.equal(queue.created.length, 0);
  });

  it('marks the chat as going on, so it does not wait for the person', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-goes-on');
    rememberRunEnd('run-goes-on', {
      endState: 'needs_attention',
      result: 'The run used up its tool rounds before the goal was met.',
      open: [],
      reason: 'budget_rounds',
      action: 'Nothing yet: the agent goes on in a new run of this chat.',
      continues: true
    });
    await settleAgentRun({ chat, runId: 'run-goes-on' }, { queue: recordingQueue() });
    assert.equal((await getAgentChatIndex().get(agent.id, chat.id)).continues, true);
  });

  it('tells the person when the new run cannot start, before or after the answer is stored', async () => {
    const agent = await newAgent();
    const ending = {
      endState: 'needs_attention',
      result: 'The run used up its tool rounds before the goal was met.',
      open: ['20 suppliers'],
      reason: 'budget_rounds',
      action: 'Nothing yet: the agent goes on in a new run of this chat.',
      continues: true
    };

    // Before: the pending end loses `continues`, and settling notifies.
    const before = await agentChat(agent, ADA, 'chat-lost-before');
    const queue = recordingQueue();
    rememberRunEnd('run-lost-before', { ...ending });
    assert.equal(
      await withdrawContinuation({ chatId: before.id, runId: 'run-lost-before' }, { queue }),
      'pending'
    );
    await settleAgentRun({ chat: before, runId: 'run-lost-before' }, { queue, agentName: 'A' });
    assert.equal(queue.created.length, 1);
    assert.match(queue.created[0].payload.text, /could not go on in a new run/);
    assert.equal((await getAgentChatIndex().get(agent.id, before.id)).continues, false);

    // After: the entry stops going on and the notice is sent, once.
    const settled = await agentChat(agent, ADA, 'chat-lost-after');
    const later = recordingQueue();
    rememberRunEnd('run-lost-after', { ...ending });
    await settleAgentRun({ chat: settled, runId: 'run-lost-after' }, { queue: later });
    assert.equal(later.created.length, 0);
    const deps = { queue: later, agentName: 'A' };
    const params = { chatId: settled.id, runId: 'run-lost-after', reason: 'budget_rounds' };
    assert.equal(await withdrawContinuation(params, deps), 'notified');
    assert.equal(await withdrawContinuation(params, deps), null, 'once');
    assert.equal(later.created.length, 1);
    assert.equal(later.created[0].runId, 'run-lost-after');
    assert.equal(later.created[0].payload.reason, 'budget_rounds');
    const entry = await getAgentChatIndex().get(agent.id, settled.id);
    assert.equal(entry.continues, false);
    assert.equal(entry.action, LOST_CONTINUATION_ACTION);
  });

  it('gets its run from the tool runner, so a real turn records its end', async () => {
    const seen = [];
    const runner = new ToolRunner({
      runTool: async (toolId, _params, options) => {
        seen.push({ toolId, run: options.run });
        return { ok: true };
      }
    });
    const run = withToolGrant(
      createRunContext({ principal: principal(ADA) }),
      ['finish_run', 'search_chats', 'read_chat'],
      { runId: 'run-through-runner' }
    );
    for (const toolId of ['finish_run', 'search_chats', 'read_chat']) {
      await runner.execute(null, {
        toolId,
        toolDef: { id: toolId, sideEffect: 'read' },
        args: {},
        toolContext: { origin: 'chat', approval: 'caller', run }
      });
    }
    assert.deepEqual(
      seen.map(entry => [entry.toolId, entry.run === run]),
      [
        ['finish_run', true],
        ['search_chats', true],
        ['read_chat', true]
      ]
    );
  });

  it('tells nobody about no_change, and falls back to done for a run that named nothing', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-quiet');
    await runAgentTool(
      'finish_run',
      { user: principal(ADA), chatId: chat.id, endState: 'no_change', result: 'Nothing new' },
      { run: { runId: 'run-2' } }
    );
    const queue = recordingQueue();
    await settleAgentRun({ chat, runId: 'run-2', status: 'success' }, { queue, agentName: 'A' });
    assert.equal(queue.created.length, 0);
    assert.equal((await getAgentChatIndex().get(agent.id, chat.id)).endState, 'no_change');

    await settleAgentRun(
      { chat, runId: 'run-3', status: 'success', content: 'Here is the summary.' },
      { queue, agentName: 'A' }
    );
    const entry = await getAgentChatIndex().get(agent.id, chat.id);
    assert.equal(entry.endState, 'done');
    assert.equal(entry.result, 'Here is the summary.');
    assert.equal(queue.created.length, 0);
  });

  it('refuses finish_run outside an agent chat and in someone else’s chat', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-of-ada');
    const plain = await getChatRepository().ensureChat({
      chatId: 'plain-chat',
      ownerId: ADA.id,
      identityMode: 'default',
      appId: 'chat'
    });
    const args = { endState: 'done', result: 'x' };
    const options = { run: { runId: 'run-x' } };
    assert.equal(
      (
        await runAgentTool(
          'finish_run',
          { user: principal(ADA), chatId: plain.id, ...args },
          options
        )
      ).code,
      'NOT_AVAILABLE'
    );
    assert.equal(
      (
        await runAgentTool(
          'finish_run',
          { user: principal(GRACE), chatId: chat.id, ...args },
          options
        )
      ).code,
      'NOT_AVAILABLE'
    );
    assert.equal(peekRunEnd('run-x'), null);
  });
});

describe('agent runs: the stored answer', () => {
  it('keeps the end on the answer and in the index when the answer is stored', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, ADA, 'chat-materialized');
    await runAgentTool(
      'finish_run',
      {
        user: principal(ADA),
        chatId: chat.id,
        endState: 'done',
        result: 'Report sent',
        open: ['Ask about Q1']
      },
      { run: { runId: 'run-m' } }
    );
    const message = await materializeAssistantTurn({
      repository: getChatRepository(),
      chatId: chat.id,
      runId: 'run-m',
      summary: { status: 'success', content: 'I sent the report.' },
      clientConnected: true
    });
    assert.deepEqual(message.agentRun, {
      endState: 'done',
      result: 'Report sent',
      open: ['Ask about Q1']
    });
    let entry = null;
    for (let i = 0; i < 50 && !entry?.endState; i += 1) {
      entry = await getAgentChatIndex().get(agent.id, chat.id);
      if (!entry?.endState) await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(entry.endState, 'done');
    assert.deepEqual(entry.openItems, ['Ask about Q1']);
  });
});

describe('agent runs: earlier chats', () => {
  it('finds a fact from another chat of the same agent and reads that chat', async () => {
    const agent = await newAgent();
    const earlier = await agentChat(agent, ADA, 'chat-fact', [
      { role: 'user', content: 'Remember: the budget code is ZEBRA-42.' },
      { role: 'assistant', content: 'Noted, the budget code is ZEBRA-42.' }
    ]);
    await settleAgentRun(
      { chat: earlier, runId: 'run-f', status: 'success', repository: getChatRepository() },
      { queue: recordingQueue(), agentName: 'A' }
    );
    const now = await agentChat(agent, ADA, 'chat-asking');

    const found = await runAgentTool('search_chats', {
      user: principal(ADA),
      chatId: now.id,
      query: 'budget code'
    });
    assert.equal(found.results.length, 1, JSON.stringify(found));
    assert.equal(found.results[0].chatId, earlier.id);
    assert.match(found.results[0].excerpt, /ZEBRA-42/);
    assert.equal(found.results[0].link, `/agents/${agent.id}/chats/${earlier.id}`);

    const read = await runAgentTool('read_chat', {
      user: principal(ADA),
      chatId: now.id,
      id: earlier.id
    });
    assert.equal(read.chatId, earlier.id);
    assert.equal(read.link, `/agents/${agent.id}/chats/${earlier.id}`);
    assert.deepEqual(
      read.messages.map(message => message.content),
      ['Remember: the budget code is ZEBRA-42.', 'Noted, the budget code is ZEBRA-42.']
    );
    assert.equal(read.endState, 'done');
  });

  it('never finds or reads a chat of another agent or another person', async () => {
    const mine = await newAgent(ADA);
    const other = await newAgent(ADA);
    const graces = await newAgent(GRACE);
    const secret = [{ role: 'user', content: 'The secret word is PELICAN.' }];
    for (const [agent, owner, id] of [
      [other, ADA, 'chat-other-agent'],
      [graces, GRACE, 'chat-of-grace']
    ]) {
      const chat = await agentChat(agent, owner, id, secret);
      await settleAgentRun(
        { chat, runId: `run-${id}`, status: 'success', repository: getChatRepository() },
        { queue: recordingQueue(), agentName: 'A' }
      );
    }
    const now = await agentChat(mine, ADA, 'chat-mine');
    const found = await runAgentTool('search_chats', {
      user: principal(ADA),
      chatId: now.id,
      query: 'pelican'
    });
    assert.deepEqual(found.results, []);
    for (const id of ['chat-other-agent', 'chat-of-grace', 'chat-mine', 'no-such-chat']) {
      const read = await runAgentTool('read_chat', { user: principal(ADA), chatId: now.id, id });
      assert.equal(read.code, 'NOT_FOUND', id);
      assert.equal(JSON.stringify(read).includes('PELICAN'), false, id);
    }
  });
});

describe('agent runs: search performance', () => {
  it('searches 2,000 chats in under 2 seconds', async () => {
    const index = getAgentChatTextIndex();
    const agent = await newAgent();
    const filler = 'weekly report status update meeting notes '.repeat(60);
    for (let i = 0; i < 2000; i += 1) {
      await index.put(agent.id, `perf-${i}`, {
        ownerId: ADA.id,
        title: `Week ${i}`,
        text: i === 1234 ? `${filler} the invoice number is 77-4411` : filler
      });
    }
    const started = Date.now();
    const hits = await index.search(agent.id, { ownerId: ADA.id, query: 'invoice 77' });
    const took = Date.now() - started;
    assert.equal(hits[0].chatId, 'perf-1234');
    assert.ok(took < 2000, `took ${took} ms`);
  });

  it('keeps the newest messages of a long chat', () => {
    const messages = Array.from({ length: 100 }, (_, i) => ({
      role: 'user',
      content: `message ${i}`
    }));
    const text = chatTextOf(messages);
    assert.ok(text.includes('message 99'));
    assert.ok(!text.includes('message 10\n'));
    assert.ok(new AgentChatTextIndex().isAvailable() === false);
  });
});

describe('agent runs: which chats get the tools', () => {
  it('offers the tools to a chat turn of an agent and to no other app', async () => {
    const user = principal(ADA);
    const agentTools = await getToolsForApp({ id: 'agt_' + 'c'.repeat(32), tools: [] }, 'en', {
      user,
      chatId: 'chat-1'
    });
    const ids = agentTools.map(tool => tool.id);
    for (const id of ['finish_run', 'search_chats', 'read_chat', 'todo_write']) {
      assert.ok(ids.includes(id), id);
    }
    assert.ok(!ids.includes('notes_write'), 'only an agent that keeps notes of its own');
    const keeping = await getToolsForApp(
      { id: 'agt_' + 'c'.repeat(32), tools: [], ownNotes: true },
      'en',
      { user, chatId: 'chat-1' }
    );
    assert.ok(keeping.some(tool => tool.id === 'notes_write'));
    const plain = await getToolsForApp({ id: 'plain-app', tools: [] }, 'en', { user, chatId: 'c' });
    assert.ok(!plain.some(tool => tool.id === 'finish_run'));
    assert.deepEqual(agentToolsFor({ chatId: null }), []);
  });

  it('offers no search or reading of earlier chats when the agent has them off', async () => {
    const tools = await getToolsForApp(
      { id: 'agt_' + 'c'.repeat(32), tools: [], earlierChats: false },
      'en',
      { user: principal(ADA), chatId: 'chat-1' }
    );
    const ids = tools.map(tool => tool.id);
    assert.ok(ids.includes('finish_run'));
    assert.ok(!ids.includes('search_chats') && !ids.includes('read_chat'));
  });
});
