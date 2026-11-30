// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every chat turn has to end by itself, because something else may never end it.
 *
 * A stored turn keeps running after the browser went away — the whole point
 * is that closing the tab no longer kills the answer — and with it goes the
 * only thing that ever ended a turn whose tool never returns. What is left
 * running holds the chat's request entry, its cluster-wide durable mark and
 * the provider connection for the life of the process, and the chat document
 * stays `running` forever. There is no client left to press Stop.
 *
 * The limits are run limits of `platform.runs` (#3781, `services/run/limits.js`):
 *
 * - a turn a person started gets the interactive time limit (60 minutes by
 *   default), stored or not; it ends through the stop path, so the loop itself
 *   carries no wall clock (`run/interactiveCeiling.test.js` drives that end);
 *   its tool rounds are `interactive.maxToolRounds`;
 * - a scheduled run keeps the loop's wall clock: the lower of the task's
 *   `maxRunMinutes` and `unattended.maxWallClockMinutes`.
 */
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import ChatService from '../services/chat/ChatService.js';
import { CHAT_MAX_TOOL_ROUNDS } from '../services/chat/chatTurnPolicies.js';
import configCache from '../configCache.js';
import { activeRequests } from '../sse.js';

/** The minimum `prep` `runTurn` reads before it calls the loop. */
const PREP = {
  app: { id: 'test-app' },
  model: { id: 'test-model' },
  llmMessages: [{ role: 'user', content: 'hi' }],
  tools: [],
  maxTokens: 100,
  llmOptions: {}
};

/** `repository` is what marks a turn durable; a bare object is enough. */
const STORED = { repository: { ensureChat: async () => null }, ownerId: 'user-1', content: 'hi' };

/**
 * A service whose loop records what it was asked to run and answers at once.
 *
 * @returns {{service: ChatService, budgets: () => Object|null}}
 */
function recordingService() {
  let seen = null;
  const service = new ChatService({
    agentLoop: {
      run: async request => {
        seen = request.policies?.budgets ?? null;
        return {
          status: 'ok',
          content: 'done',
          finishReason: 'stop',
          messages: [],
          usage: null
        };
      }
    },
    runLog: { startRun: async () => {}, append: () => {}, endRun: async () => {} },
    logInteraction: () => {},
    telemetry: { recordTurn: () => {}, recordError: () => {} }
  });
  return { service, budgets: () => seen };
}

/**
 * Drive one turn and hand back the budgets the loop was given.
 *
 * @param {Object|null} persistence - durable context, or null for an ordinary turn
 * @param {Object} [extra] - further `runTurn` parameters
 * @returns {Promise<Object|null>}
 */
async function budgetsFor(persistence, extra = {}) {
  const { service, budgets } = recordingService();
  const chatId = `wall-clock-${persistence ? 'durable' : 'ephemeral'}-${Math.random()}`;
  try {
    await service.runTurn({
      prep: PREP,
      chatId,
      streaming: false,
      user: { id: 'user-1', groups: ['users'], permissions: {} },
      persistence,
      onRunService: false,
      ...extra
    });
  } finally {
    activeRequests.delete(chatId);
  }
  return budgets();
}

afterEach(() => mock.restoreAll());

describe('chat turns are bounded by the run limits', () => {
  it("gives a person's turn its tool rounds and no wall clock in the loop, stored or not", async () => {
    for (const persistence of [STORED, null]) {
      const budgets = await budgetsFor(persistence);
      assert.equal(
        budgets?.maxWallClockMs,
        undefined,
        "a person's turn ends at its time limit through the stop path, which keeps the answer"
      );
      assert.equal(budgets?.maxToolRounds, CHAT_MAX_TOOL_ROUNDS);
    }
  });

  it("reads a person's tool rounds from platform.runs.interactive", async () => {
    mock.method(configCache, 'getPlatform', () => ({
      runs: { interactive: { maxToolRounds: 12 } }
    }));
    assert.equal((await budgetsFor(STORED))?.maxToolRounds, 12);
  });

  it('gives a scheduled run the lower of maxRunMinutes and the unattended limit', async () => {
    const scheduled = { trigger: { type: 'schedule', source: 'scheduled-task' } };
    assert.equal(
      (await budgetsFor(STORED, { ...scheduled, maxWallClockMs: 20 * 60_000 }))?.maxWallClockMs,
      20 * 60_000,
      'the task allows less than the pool'
    );
    assert.equal(
      (await budgetsFor(STORED, scheduled))?.maxWallClockMs,
      30 * 60_000,
      'without a task limit: unattended.maxWallClockMinutes, 30 by default'
    );
    mock.method(configCache, 'getPlatform', () => ({
      runs: { unattended: { maxWallClockMinutes: 10 } }
    }));
    assert.equal(
      (await budgetsFor(STORED, { ...scheduled, maxWallClockMs: 20 * 60_000 }))?.maxWallClockMs,
      10 * 60_000,
      'the pool allows less than the task'
    );
  });

  it("lowers a scheduled run's wall clock through the owner's group", async () => {
    mock.method(configCache, 'getGroups', () => ({
      data: {
        groups: { users: { id: 'users', runLimits: { unattended: { maxWallClockMinutes: 5 } } } }
      }
    }));
    const budgets = await budgetsFor(STORED, { trigger: { type: 'schedule' } });
    assert.equal(budgets?.maxWallClockMs, 5 * 60_000);
    assert.equal(budgets?.maxToolRounds, CHAT_MAX_TOOL_ROUNDS);
  });
});
