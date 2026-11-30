// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The time limit of an answer a person waits for (#3781).
 *
 * A turn a person started ends at `platform.runs.interactive.maxWallClockMinutes`
 * (60 minutes by default, lowered by the person's groups) through the stop
 * path: the turn is aborted with the cause `time_limit`, which names the
 * setting and its value, and the answer keeps what it wrote — stored as a
 * stopped answer, not as a failure. Driven on a fake clock: the loop waits
 * until its signal is aborted and then returns what it had written, as the
 * agent loop does.
 *
 * Run: node --test server/tests/run/interactiveCeiling.test.js
 */
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import ChatService from '../../services/chat/ChatService.js';
import configCache from '../../configCache.js';
import { activeRequests } from '../../sse.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';

const MINUTE = 60_000;

const PREP = {
  app: { id: 'test-app' },
  model: { id: 'test-model' },
  llmMessages: [{ role: 'user', content: 'Write a long report' }],
  tools: [],
  maxTokens: 100,
  llmOptions: {}
};

/** Let pending promise callbacks run (the fake clock does not move). */
async function settle() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/**
 * A stored turn whose loop writes a partial answer and then waits until it is
 * stopped. Records what is stored and what the stream is told.
 */
function harness() {
  const stored = [];
  const ended = [];
  let loopStarted = false;
  let loopSignal = null;
  const service = new ChatService({
    agentLoop: {
      run: request => {
        loopStarted = true;
        loopSignal = request.signal;
        return new Promise(resolve => {
          const finish = () =>
            resolve({
              status: 'aborted',
              content: 'Partial answer',
              finishReason: 'aborted',
              messages: [],
              usage: null,
              error: request.signal.reason
            });
          if (request.signal.aborted) finish();
          else request.signal.addEventListener('abort', finish, { once: true });
        });
      }
    },
    runLog: { startRun: async () => {}, append: () => {}, endRun: async () => {} },
    logInteraction: () => {},
    telemetry: { recordTurn: () => {}, recordError: () => {}, recordChatCallEnd: () => {} }
  });
  const repository = {
    isAvailable: () => true,
    ensureChat: async () => ({ id: 'chat-ceiling' }),
    appendMessage: async (chatId, message) => {
      stored.push(message);
      return { message: { id: `m${stored.length}`, ...message } };
    },
    releaseRun: async () => ({ chat: { id: 'chat-ceiling' } }),
    updateChat: async () => ({})
  };
  const emitter = {
    runId: null,
    emit: (type, data) => {
      if (type === SSE_V2_EVENTS.RUN_ENDED) ended.push(data);
      return null;
    }
  };
  return {
    service,
    repository,
    emitter,
    stored,
    ended,
    started: () => loopStarted,
    signal: () => loopSignal
  };
}

function startTurn(h, { chatId, user, trigger } = {}) {
  return h.service.runTurn({
    prep: PREP,
    chatId,
    emitter: h.emitter,
    streaming: false,
    user: user || { id: 'user-1', groups: ['users'], permissions: {} },
    persistence: { repository: h.repository, ownerId: 'user-1', content: 'Write a long report' },
    onRunService: false,
    ...(trigger ? { trigger } : {})
  });
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

describe('the time limit of an answer a person waits for', () => {
  it('stops the turn at 60 minutes, names the limit and keeps the partial answer', async () => {
    const h = harness();
    const chatId = 'chat-ceiling-default';
    try {
      const turn = startTurn(h, { chatId });
      await settle();
      assert.equal(h.started(), true, 'the loop runs');

      mock.timers.tick(60 * MINUTE - 1);
      await settle();
      assert.equal(h.signal().aborted, false, 'not a moment early');

      mock.timers.tick(1);
      await settle();
      assert.equal(h.signal().aborted, true, 'stopped at the limit');
      const result = await turn;

      assert.equal(result.status, 'aborted');
      assert.equal(result.content, 'Partial answer');
      assert.equal(result.abortCause.kind, 'time_limit');
      assert.deepEqual(result.abortCause.limit, {
        key: 'runs.interactive.maxWallClockMinutes',
        value: 60,
        unit: 'minutes'
      });
      assert.equal(result.abortCause.actor.type, 'system');

      const answer = h.stored.find(message => message.role === 'assistant');
      assert.ok(answer, 'the answer is stored');
      assert.equal(answer.content, 'Partial answer', 'with what it wrote');
      assert.equal(answer.error.code, 'ABORTED', 'as a stopped answer, not a failure');
      assert.equal(answer.error.cause.kind, 'time_limit');
      assert.equal(answer.error.cause.limit.value, 60);

      assert.equal(h.ended.length, 1);
      assert.equal(h.ended[0].status, 'aborted');
      assert.equal(h.ended[0].cause.kind, 'time_limit');
    } finally {
      activeRequests.delete(chatId);
    }
  });

  it('follows platform.runs.interactive.maxWallClockMinutes', async () => {
    mock.method(configCache, 'getPlatform', () => ({
      runs: { interactive: { maxWallClockMinutes: 5 } }
    }));
    const h = harness();
    const chatId = 'chat-ceiling-platform';
    try {
      const turn = startTurn(h, { chatId });
      await settle();
      mock.timers.tick(5 * MINUTE);
      await settle();
      assert.equal(h.signal().aborted, true, 'stopped at the limit');
      const result = await turn;
      assert.equal(result.abortCause.kind, 'time_limit');
      assert.equal(result.abortCause.limit.value, 5);
    } finally {
      activeRequests.delete(chatId);
    }
  });

  it("is lowered by the person's group", async () => {
    mock.method(configCache, 'getGroups', () => ({
      data: {
        groups: {
          users: { id: 'users', runLimits: { interactive: { maxWallClockMinutes: 15 } } },
          other: { id: 'other' }
        }
      }
    }));
    const h = harness();
    const chatId = 'chat-ceiling-group';
    try {
      const turn = startTurn(h, { chatId });
      await settle();
      mock.timers.tick(15 * MINUTE);
      await settle();
      assert.equal(h.signal().aborted, true, 'stopped at the group limit');
      const result = await turn;
      assert.equal(result.abortCause.kind, 'time_limit');
      assert.equal(result.abortCause.limit.value, 15);
    } finally {
      activeRequests.delete(chatId);
    }

    // A member of a group without an entry keeps the installation's limit.
    const other = harness();
    const otherChat = 'chat-ceiling-group-other';
    try {
      const turn = startTurn(other, {
        chatId: otherChat,
        user: { id: 'user-2', groups: ['other'], permissions: {} }
      });
      await settle();
      mock.timers.tick(15 * MINUTE);
      await settle();
      assert.equal(other.signal().aborted, false);
      mock.timers.tick(45 * MINUTE);
      await settle();
      assert.equal(other.signal().aborted, true, 'stopped at the installation limit');
      const result = await turn;
      assert.equal(result.abortCause.limit.value, 60);
    } finally {
      activeRequests.delete(otherChat);
    }
  });

  it('does not stop a turn that ended before the limit', async () => {
    const h = harness();
    let signal = null;
    h.service.agentLoop = {
      run: async request => {
        signal = request.signal;
        return { status: 'ok', content: 'done', finishReason: 'stop', messages: [], usage: null };
      }
    };
    const chatId = 'chat-ceiling-done';
    try {
      const result = await startTurn(h, { chatId });
      assert.equal(result.status, 'ok');
      mock.timers.tick(120 * MINUTE);
      await settle();
      assert.equal(signal.aborted, false, 'the timer was cleared when the turn ended');
      assert.equal(h.ended[0].status, 'ok');
    } finally {
      activeRequests.delete(chatId);
    }
  });

  it('leaves a scheduled run to its wall clock in the loop', async () => {
    const h = harness();
    const chatId = 'chat-ceiling-scheduled';
    try {
      const turn = startTurn(h, { chatId, trigger: { type: 'schedule' } });
      await settle();
      mock.timers.tick(120 * MINUTE);
      await settle();
      assert.equal(h.signal().aborted, false, 'no stop: the loop budget ends an unattended run');
      const controller = activeRequests.get(chatId);
      controller.abort();
      await turn;
    } finally {
      activeRequests.delete(chatId);
    }
  });
});
