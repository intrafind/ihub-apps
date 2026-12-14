// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/chats/{chatId}/delegates` (#3196): the sub-agents a chat started,
 * from their hidden chats, for the chat's owner only; where each stands is
 * written by `ChatRepository.recordDelegate`.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../../configCache.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../../storage/bootstrap.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import registerChatRoutes from '../../routes/chats.js';
import errorHandler from '../../middleware/errorHandler.js';
import { delegateItemOf, delegatesOfChat } from '../../services/delegation/chatDelegates.js';

const ADA = { id: 'user-ada', name: 'Ada', groups: ['users'] };
const GRACE = { id: 'user-grace', name: 'Grace', groups: ['users'] };

let baseDir;

function handlersOf(method, suffix) {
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
  const route = routes.find(entry => entry.verb === method && entry.routePath.endsWith(suffix));
  assert.ok(route, `${method} ${suffix} is registered`);
  return route.handlers;
}

const listHandlers = handlersOf('get', '/api/chats/:chatId/delegates');

async function drive(handlers, { params = {}, query = {}, user }) {
  const req = { params, query, body: {}, headers: {}, user };
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  res.end = () => res;
  for (let index = 1; index < handlers.length; index += 1) {
    let advanced = false;
    try {
      await handlers[index](req, res, () => {
        advanced = true;
      });
    } catch (error) {
      errorHandler(error, req, res, () => {});
      break;
    }
    if (index < handlers.length - 1 && !advanced) break;
  }
  return res;
}

/** A parent chat with sub-agent chats, each with where its sub-agent stands. */
async function seedParent(parentChatId, children) {
  const repository = getChatRepository();
  await repository.ensureChat({ chatId: parentChatId, ownerId: ADA.id, appId: 'chat' });
  for (const child of children) {
    await repository.ensureDelegateChat({
      parentChatId,
      chatId: child.chatId,
      ownerId: ADA.id,
      appId: 'chat',
      title: child.title
    });
    if (child.delegate) await repository.recordDelegate(child.chatId, child.delegate);
  }
}

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-delegates-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  configCache.setCacheEntry('config/features.json', { chatPersistence: true, subAgents: true });
  configCache.setCacheEntry('config/platform.json', { chats: { enabled: true } });
});

after(async () => {
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('GET /api/chats/:chatId/delegates', () => {
  it('lists the sub-agents of the chat, newest first, with their state and report', async () => {
    await seedParent('chat-parent-1', [
      {
        chatId: 'chat-parent-1-sub-a',
        title: 'Find the 2025 travel policy',
        delegate: {
          runId: 'run-p1-a',
          parentRunId: 'run-p1',
          state: 'completed',
          startedAt: '2026-12-14T10:00:00.000Z',
          endedAt: '2026-12-14T10:01:00.000Z',
          reportId: 'artifact-a',
          reportName: 'Sub-agent report: Find the 2025 travel policy',
          openQuestions: 2
        }
      },
      {
        chatId: 'chat-parent-1-sub-b',
        title: 'Compare the hotel limits',
        delegate: {
          runId: 'run-p1-b',
          parentRunId: 'run-p1',
          state: 'running',
          startedAt: '2026-12-14T10:00:30.000Z'
        }
      }
    ]);

    const res = await drive(listHandlers, { params: { chatId: 'chat-parent-1' }, user: ADA });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.nextCursor, null);
    assert.deepEqual(
      res.body.items.map(item => [item.runId, item.state]),
      [
        ['run-p1-b', 'running'],
        ['run-p1-a', 'completed']
      ]
    );
    const done = res.body.items[1];
    assert.deepEqual(done.report, {
      id: 'artifact-a',
      name: 'Sub-agent report: Find the 2025 travel policy',
      mimeType: 'text/markdown'
    });
    assert.equal(done.openQuestions, 2);
    assert.equal(done.title, 'Find the 2025 travel policy');
    assert.equal(done.parentRunId, 'run-p1');
    assert.equal(res.body.items[0].report, null);
  });

  it('pages with limit and cursor', async () => {
    const first = await drive(listHandlers, {
      params: { chatId: 'chat-parent-1' },
      query: { limit: '1' },
      user: ADA
    });
    assert.equal(first.body.items.length, 1);
    assert.ok(first.body.nextCursor);
    const second = await drive(listHandlers, {
      params: { chatId: 'chat-parent-1' },
      query: { limit: '1', cursor: first.body.nextCursor },
      user: ADA
    });
    assert.equal(second.body.items.length, 1);
    assert.notEqual(second.body.items[0].runId, first.body.items[0].runId);
  });

  it('answers 404 to another user, as for the chat itself', async () => {
    const res = await drive(listHandlers, { params: { chatId: 'chat-parent-1' }, user: GRACE });
    assert.equal(res.statusCode, 404);
  });

  it('lists nothing for a chat without sub-agents', async () => {
    await getChatRepository().ensureChat({
      chatId: 'chat-plain',
      ownerId: ADA.id,
      appId: 'chat'
    });
    const res = await drive(listHandlers, { params: { chatId: 'chat-plain' }, user: ADA });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.items, []);
  });
});

describe('delegatesOfChat', () => {
  const parent = {
    id: 'chat-p',
    ownerId: ADA.id,
    delegateChatIds: ['sub-1', 'sub-2', 'sub-3', 'sub-4']
  };
  const hidden = (id, delegate) => ({
    id,
    kind: 'delegate',
    parentChatId: 'chat-p',
    ownerId: ADA.id,
    title: id,
    delegate
  });

  it('reads only the chats of the page, newest started first', async () => {
    const read = [];
    const repository = {
      getChat: async id => {
        read.push(id);
        return hidden(id, { runId: `run-${id}`, state: 'completed' });
      }
    };
    const page = await delegatesOfChat(parent, { repository, limit: 2 });
    assert.deepEqual(read, ['sub-4', 'sub-3']);
    assert.ok(page.nextCursor);
    read.length = 0;
    const next = await delegatesOfChat(parent, { repository, limit: 2, cursor: page.nextCursor });
    assert.deepEqual(read, ['sub-2', 'sub-1']);
    assert.equal(next.nextCursor, null);
  });

  it('lists a sub-agent recorded as running as stopped once its run or its parent ended', async () => {
    const records = {
      'sub-1': { runId: 'run-1', parentRunId: 'parent-ended', state: 'running' },
      'sub-2': { runId: 'run-ended', parentRunId: 'parent-live', state: 'running' },
      'sub-3': { runId: 'run-3', parentRunId: 'parent-live', state: 'running' },
      'sub-4': { runId: 'run-4', parentRunId: 'parent-ended', state: 'completed' }
    };
    const repository = { getChat: async id => hidden(id, records[id]) };
    const runLog = { hasEnded: async runId => runId.endsWith('-ended') };
    const { items } = await delegatesOfChat(parent, { repository, runLog, limit: 10 });
    const stateOf = Object.fromEntries(items.map(item => [item.chatId, item.state]));
    assert.deepEqual(stateOf, {
      'sub-1': 'stopped',
      'sub-2': 'stopped',
      'sub-3': 'running',
      'sub-4': 'completed'
    });
  });
});

describe('ChatRepository.recordDelegate', () => {
  it('writes only to a sub-agent chat, and a patch cannot change it', async () => {
    const repository = getChatRepository();
    assert.equal(
      await repository.recordDelegate('chat-plain', { runId: 'x', state: 'completed' }),
      null
    );
    await repository.updateChat('chat-parent-1-sub-a', { delegate: { state: 'failed' } });
    const kept = await repository.getChat('chat-parent-1-sub-a');
    assert.equal(kept.delegate.state, 'completed');
  });

  it('a sub-agent chat with no record yet is listed as running', () => {
    const item = delegateItemOf({ id: 'c1', title: 'Task', createdAt: '2026-12-14T09:00:00Z' });
    assert.equal(item.state, 'running');
    assert.equal(item.startedAt, '2026-12-14T09:00:00Z');
    assert.equal(item.report, null);
  });
});
