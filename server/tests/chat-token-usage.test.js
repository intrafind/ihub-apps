// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How many tokens a chat has used (`services/chat/chatTokenUsage.js`): counted
 * per model call, stored with the chat's own writes, read with its sub-agents
 * by `GET /api/chats/{chatId}/usage`.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../configCache.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { publicChatView } from '../services/chat/chatToolApproval.js';
import { countToolCall } from '../services/usage/workUsage.js';
import {
  _resetChatTokenUsage,
  knownUsageOfChat,
  noteCallTokens,
  takePending,
  tallyRun,
  usageOfChat
} from '../services/chat/chatTokenUsage.js';
import { recordLlmCall } from '../services/usage/usageRecorder.js';
import {
  currentUsageAttribution,
  withUsageAttribution
} from '../services/usage/usageAttribution.js';
import registerChatRoutes from '../routes/chats.js';
import errorHandler from '../middleware/errorHandler.js';

const ADA = { id: 'user-ada', name: 'Ada', groups: ['users'] };
const GRACE = { id: 'user-grace', name: 'Grace', groups: ['users'] };
const usage = (promptTokens, completionTokens) => ({ promptTokens, completionTokens });
const pair = (inputTokens, outputTokens, toolCalls = 0) => ({
  inputTokens,
  outputTokens,
  toolCalls
});
const tokens = (inputTokens, outputTokens) => ({ inputTokens, outputTokens });

let baseDir;
const repository = () => getChatRepository();
const newChat = chatId => repository().ensureChat({ chatId, ownerId: ADA.id, appId: 'chat' });
const usageOf = async (chatId, deps = {}) =>
  usageOfChat(await repository().getChat(chatId), { repository: repository(), ...deps });

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-tokens-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  configCache.setCacheEntry('config/features.json', {
    chatPersistence: true,
    usageTracking: false
  });
  configCache.setCacheEntry('config/platform.json', { chats: { enabled: true } });
});

beforeEach(() => _resetChatTokenUsage());

after(async () => {
  _resetChatTokenUsage();
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('the tokens a chat has used', () => {
  it('counts every call, helpers apart, and stores them with the next write of the chat', async () => {
    await newChat('tok-1');
    // Usage tracking is off: the chat's own count does not depend on it.
    await recordLlmCall({ chatId: 'tok-1', runId: 'r1', usage: usage(100, 10) });
    await recordLlmCall({ chatId: 'tok-1', runId: 'r1', usage: usage(150, 20) });
    await recordLlmCall({ chatId: 'tok-1', helper: true, usage: usage(30, 5) });
    const none = { ...pair(0, 0), count: 0 };
    const expected = { answers: pair(250, 30), helpers: pair(30, 5), subAgents: none };

    const waiting = await usageOf('tok-1');
    assert.deepEqual(waiting, { ...pair(280, 35), ...expected });

    await repository().updateChat('tok-1', { status: 'active' });
    assert.equal(takePending('tok-1'), null, 'the write took the counts along');
    const chat = await repository().getChat('tok-1');
    assert.deepEqual(chat.tokenUsage, expected);
    const stored = await usageOf('tok-1');
    assert.deepEqual(tokens(stored.inputTokens, stored.outputTokens), tokens(280, 35));
    assert.equal('tokenUsage' in publicChatView(chat), false);
  });

  it('ignores a patch of the count, and keeps counts whose write failed', async () => {
    await newChat('tok-2');
    noteCallTokens({ chatId: 'tok-2', usage: usage(7, 3) });
    const documents = repository().documents;
    const put = documents.put;
    documents.put = async () => {
      throw new Error('disk full');
    };
    try {
      await assert.rejects(repository().updateChat('tok-2', {}), /disk full/);
    } finally {
      documents.put = put;
    }
    await repository().updateChat('tok-2', { tokenUsage: { answers: pair(1, 1) } });
    assert.deepEqual((await repository().getChat('tok-2')).tokenUsage.answers, pair(7, 3));
  });

  it('starts an older chat with what its stored answers used, each answer once', async () => {
    await newChat('tok-3');
    const answer = (runId, tokens) =>
      repository().appendMessage('tok-3', {
        role: 'assistant',
        content: 'Hi',
        runId,
        usage: tokens
      });
    await answer('old', usage(40, 4));
    assert.equal((await repository().getChat('tok-3')).tokenUsage, undefined);
    assert.deepEqual((await usageOf('tok-3')).answers, pair(40, 4));

    noteCallTokens({ chatId: 'tok-3', runId: 'new', usage: usage(60, 6) });
    await answer('new', usage(60, 6));
    assert.deepEqual((await repository().getChat('tok-3')).tokenUsage.answers, pair(100, 10));
    assert.deepEqual((await usageOf('tok-3')).answers, pair(100, 10));
  });

  it('counts a run for whoever waits for it, stored chat or not', () => {
    const end = tallyRun('child');
    noteCallTokens({ chatId: 'agent:child:1', runId: 'child', usage: usage(5, 1) });
    noteCallTokens({ runId: 'child', helper: true, usage: usage(2, 1) });
    noteCallTokens({ runId: 'other', usage: usage(9, 9) });
    assert.deepEqual(end(), tokens(7, 2));
    assert.equal(takePending('agent:child:1'), null);
  });

  it('keeps the outer chat for a run that has no stored chat of its own', () => {
    withUsageAttribution({ chatId: 'chat-a' }, () => {
      withUsageAttribution({ chatId: 'workflow:exec:step' }, () =>
        assert.equal(currentUsageAttribution().chatId, 'chat-a')
      );
      withUsageAttribution({ chatId: 'chat-a-sub' }, () =>
        assert.equal(currentUsageAttribution().chatId, 'chat-a-sub')
      );
    });
  });

  it('counts tool calls, those of a sub-agent on both chats, and reads them for a list', async () => {
    await newChat('tok-5');
    assert.equal(knownUsageOfChat(await repository().getChat('tok-5')), null);
    countToolCall({ toolId: 'web-search', chatId: 'tok-5' });
    countToolCall({ toolId: 'ask_user', chatId: 'tok-5' });
    withUsageAttribution({ chatId: 'tok-5' }, () =>
      countToolCall({ toolId: 'web-search', chatId: 'workflow-chat' })
    );
    tallyRun('kid', { parentChatId: 'tok-5' });
    countToolCall({ toolId: 'web-search', runId: 'kid' });
    noteCallTokens({ chatId: 'tok-5', usage: usage(9, 1) });
    const { toolCalls, answers, subAgents } = await usageOf('tok-5');
    assert.deepEqual([toolCalls, answers.toolCalls, subAgents.toolCalls], [3, 2, 1]);
    await repository().writeTokenUsage('tok-5');
    assert.deepEqual(knownUsageOfChat(await repository().getChat('tok-5')), pair(9, 1, 3));
  });

  it('drops the counts of a deleted chat', async () => {
    await newChat('tok-4');
    noteCallTokens({ chatId: 'tok-4', usage: usage(1, 1) });
    await repository().deleteChat('tok-4');
    assert.equal(takePending('tok-4'), null);
  });
});

describe('GET /api/chats/:chatId/usage', () => {
  const routes = [];
  const record =
    verb =>
    (routePath, ...handlers) =>
      routes.push({ verb, routePath, handlers });
  registerChatRoutes({
    get: record('get'),
    post: record('post'),
    put: record('put'),
    patch: record('patch'),
    delete: record('delete'),
    use: () => {}
  });
  const { handlers } = routes.find(
    entry => entry.verb === 'get' && entry.routePath.endsWith('/api/chats/:chatId/usage')
  );

  async function read(chatId, user) {
    const req = { params: { chatId }, query: {}, body: {}, headers: {}, user };
    const res = { statusCode: 200, body: null, setHeader: () => res, end: () => res };
    res.status = code => {
      res.statusCode = code;
      return res;
    };
    res.type = () => res;
    res.json = value => {
      res.body = value;
      return res;
    };
    try {
      await handlers.at(-1)(req, res);
    } catch (error) {
      errorHandler(error, req, res, () => {});
    }
    return res;
  }

  async function startSubAgent(parentChatId, id) {
    await repository().ensureDelegateChat({
      parentChatId,
      chatId: `tok-sub-${id}`,
      ownerId: ADA.id,
      appId: 'chat',
      title: `Task ${id}`
    });
    await repository().recordDelegate(`tok-sub-${id}`, {
      runId: `run-${id}`,
      parentRunId: 'run-parent',
      state: 'completed'
    });
  }

  it('counts sub-agents apart, also when their own chats are gone, for the owner only', async () => {
    await newChat('tok-parent');
    noteCallTokens({ chatId: 'tok-parent', usage: usage(100, 10) });
    for (const id of ['a', 'b']) {
      await startSubAgent('tok-parent', id);
      const end = tallyRun(`run-${id}`, { chatId: `tok-sub-${id}`, parentChatId: 'tok-parent' });
      noteCallTokens({ chatId: `tok-sub-${id}`, runId: `run-${id}`, usage: usage(2000, 200) });
      // A workflow the sub-agent ran: another run in the same hidden chat.
      noteCallTokens({ chatId: `tok-sub-${id}`, runId: `flow-${id}`, usage: usage(10, 1) });
      assert.deepEqual(end(), tokens(2010, 201));
    }
    const expected = {
      ...pair(4120, 412),
      answers: pair(100, 10),
      helpers: pair(0, 0),
      subAgents: { ...pair(4020, 402), count: 2 }
    };
    const own = await read('tok-parent', ADA);
    assert.equal(own.statusCode, 200);
    assert.deepEqual(own.body, expected);
    assert.equal((await read('tok-parent', GRACE)).statusCode, 404);
    assert.equal((await read('tok-missing', ADA)).statusCode, 404);

    await repository().writeTokenUsage('tok-parent');
    await repository().deleteChat('tok-sub-a');
    await repository().deleteChat('tok-sub-b');
    assert.equal(takePending('tok-parent'), null);
    assert.deepEqual((await read('tok-parent', ADA)).body, expected);
  });

  it('starts an older chat with what the runs of its sub-agents used, once', async () => {
    await newChat('tok-older');
    await startSubAgent('tok-older', 'old');
    // As a chat looked before the count: no `tokenUsage` on it.
    const { data, etag } = await repository().documents.get('chats', 'tok-older');
    const { tokenUsage, ...before } = data;
    assert.equal(tokenUsage.subAgents.count, 1);
    await repository().documents.put('chats', 'tok-older', before, { ownerId: ADA.id, etag });

    const runUsage = async runId => (runId === 'run-old' ? usage(500, 50) : null);
    const older = await usageOf('tok-older', { runUsage });
    assert.deepEqual(older.subAgents, { ...pair(500, 50), count: 1 });

    // A new sub-agent beside it counts once.
    noteCallTokens({ chatId: 'tok-older', usage: usage(1, 1) });
    await startSubAgent('tok-older', 'new');
    assert.equal((await usageOf('tok-older')).subAgents.count, 2);
  });
});
