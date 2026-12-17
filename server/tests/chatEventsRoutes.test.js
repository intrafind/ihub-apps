// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/chats/{chatId}/events` and `DELETE /api/chats/{chatId}/events/{eventId}`
 * (#3197): the events that wait for a chat, read like the chat, cancelled by
 * its owner only; deleting the chat deletes them.
 *
 * Run: node --test server/tests/chatEventsRoutes.test.js
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../configCache.js';
import { bootstrapStorage, getStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import registerChatRoutes from '../routes/chats.js';
import errorHandler from '../middleware/errorHandler.js';
import { createRecordSeal } from '../services/run/jobs/jobSeal.js';
import {
  EVENT_SEAL_INFO,
  EventQueue,
  setEventQueueForTests
} from '../services/run/events/EventQueue.js';
import { deleteChatWithCascade } from '../services/chat/chatDeletion.js';
import { resetSteersForTests } from '../services/loop/steering.js';

const ADA = { id: 'user-ada', name: 'Ada', groups: ['users'] };
const GRACE = { id: 'user-grace', name: 'Grace', groups: ['users'] };

let baseDir;
let queue;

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

const listHandlers = handlersOf('get', '/api/chats/:chatId/events');
const cancelHandlers = handlersOf('delete', '/api/chats/:chatId/events/:eventId');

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
  res.type = () => res;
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

let chats = 0;

/** A chat of Ada with one message she sent into its running answer. */
async function chatWithSteer(text = 'also check 2023', mode = 'steer') {
  chats += 1;
  const chatId = `chat-events-${chats}`;
  await getChatRepository().ensureChat({ chatId, ownerId: ADA.id, appId: 'chat' });
  const event = await queue.create({
    chatId,
    ownerId: ADA.id,
    type: 'steer',
    origin: 'person',
    by: ADA.id,
    runId: `chat-run-events-${chats}`,
    payload: { text, mode }
  });
  return { chatId, event };
}

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-events-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  configCache.setCacheEntry('config/features.json', { chatPersistence: true, steering: true });
  configCache.setCacheEntry('config/platform.json', { chats: { enabled: true } });
  queue = new EventQueue({
    documents: getStorage().documents,
    seal: createRecordSeal({
      info: EVENT_SEAL_INFO,
      kinds: ['event', 'claim'],
      keySource: () => 'ab'.repeat(32)
    })
  });
  setEventQueueForTests(queue);
  resetSteersForTests();
});

after(async () => {
  setEventQueueForTests(null);
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('GET /api/chats/:chatId/events', () => {
  it('lists the pending events with what the owner wrote', async () => {
    const { chatId, event } = await chatWithSteer('later please', 'afterwards');
    const res = await drive(listHandlers, {
      params: { chatId },
      query: { state: 'pending' },
      user: ADA
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.nextCursor, null);
    assert.deepEqual(res.body.items, [
      {
        id: event.id,
        type: 'steer',
        state: 'pending',
        origin: 'person',
        createdAt: event.createdAt,
        runId: event.runId,
        kind: 'send_after',
        text: 'later please'
      }
    ]);
  });

  it('answers 400 for an unknown state and 404 to another user', async () => {
    const { chatId } = await chatWithSteer();
    const bad = await drive(listHandlers, { params: { chatId }, query: { state: 'x' }, user: ADA });
    assert.equal(bad.statusCode, 400);
    const other = await drive(listHandlers, { params: { chatId }, user: GRACE });
    assert.equal(other.statusCode, 404);
  });
});

describe('DELETE /api/chats/:chatId/events/:eventId', () => {
  it('cancels a pending message once; it is never read', async () => {
    const { chatId, event } = await chatWithSteer();
    const res = await drive(cancelHandlers, { params: { chatId, eventId: event.id }, user: ADA });
    assert.equal(res.statusCode, 204);
    assert.equal((await queue.find(chatId, event.id)).state, 'cancelled');
    const again = await drive(cancelHandlers, { params: { chatId, eventId: event.id }, user: ADA });
    assert.equal(again.statusCode, 204);
  });

  it('answers 409 STEER_ALREADY_APPLIED for a message the answer read', async () => {
    const { chatId, event } = await chatWithSteer();
    await queue.claim(event, { outcome: 'apply', runId: event.runId });
    const res = await drive(cancelHandlers, { params: { chatId, eventId: event.id }, user: ADA });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'STEER_ALREADY_APPLIED');
  });

  it('answers 404 for an unknown event and to another user', async () => {
    const { chatId, event } = await chatWithSteer();
    const unknown = await drive(cancelHandlers, {
      params: { chatId, eventId: 'no-such-event' },
      user: ADA
    });
    assert.equal(unknown.statusCode, 404);
    const other = await drive(cancelHandlers, {
      params: { chatId, eventId: event.id },
      user: GRACE
    });
    assert.equal(other.statusCode, 404);
    assert.equal((await queue.find(chatId, event.id)).state, 'pending');
  });
});

describe('a follow-up of a chat', () => {
  async function chatWithFollowUp() {
    chats += 1;
    const chatId = `chat-events-${chats}`;
    await getChatRepository().ensureChat({ chatId, ownerId: ADA.id, appId: 'chat' });
    const event = await queue.create({
      chatId,
      ownerId: ADA.id,
      type: 'followup',
      origin: 'followup',
      by: ADA.id,
      payload: { text: 'Check the ticket again.' },
      dueAt: '2026-12-15T08:00:00.000Z',
      cancelOn: 'user_message'
    });
    return { chatId, event };
  }

  it("is listed with its stored prompt, due time, what cancels it and the owner's cancel", async () => {
    const { chatId, event } = await chatWithFollowUp();
    const res = await drive(listHandlers, { params: { chatId }, query: {}, user: ADA });
    assert.deepEqual(res.body.items, [
      {
        id: event.id,
        type: 'followup',
        state: 'pending',
        origin: 'followup',
        createdAt: event.createdAt,
        dueAt: '2026-12-15T08:00:00.000Z',
        text: 'Check the ticket again.',
        cancelOn: ['user_message'],
        actions: ['cancel']
      }
    ]);
  });

  it('is cancelled by its owner, and answers 409 FOLLOWUP_NOT_PENDING once it started', async () => {
    const pending = await chatWithFollowUp();
    const res = await drive(cancelHandlers, {
      params: { chatId: pending.chatId, eventId: pending.event.id },
      user: ADA
    });
    assert.equal(res.statusCode, 204);
    const started = await chatWithFollowUp();
    await queue.claim(started.event, { outcome: 'fire', runId: 'chat-run-fired' });
    const late = await drive(cancelHandlers, {
      params: { chatId: started.chatId, eventId: started.event.id },
      user: ADA
    });
    assert.equal(late.statusCode, 409);
    assert.equal(late.body.code, 'FOLLOWUP_NOT_PENDING');
  });
});

describe('deleting a chat', () => {
  it('deletes its events and their claims', async () => {
    const { chatId, event } = await chatWithSteer();
    await queue.claim(event, { outcome: 'apply', runId: event.runId });
    await deleteChatWithCascade(getChatRepository(), chatId, {
      deleteRun: async () => {},
      removeWorkflowState: async () => {},
      component: 'test'
    });
    assert.deepEqual(await queue.entries(chatId), []);
  });
});
