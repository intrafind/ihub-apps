// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `sendSteer` (`services/loop/steerMessage.js`): what is recorded on the
 * run's ledger for a message into a running answer. The human-events route
 * records it whether an answer took it or not; the messages route records it
 * only when an answer took it, because it answers `CHAT_BUSY` otherwise.
 *
 * Run: node --test server/tests/loop/steerMessage.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { sendSteer } from '../../services/loop/steerMessage.js';

function fakes(routed) {
  const appended = [];
  const routes = [];
  return {
    appended,
    routes,
    deps: {
      log: {
        getRunMeta: () => ({ refs: { chatId: 'chat-1' } }),
        identityMode: () => 'default',
        appendRecovered: async (runId, type, data) => {
          appended.push({ runId, type, data });
          return { seq: appended.length };
        },
        isJournalDeleted: async () => false
      },
      interactions: { listPending: async () => [] },
      route: async (runId, steer) => {
        routes.push({ runId, steer, recordedBefore: appended.length });
        return routed;
      }
    }
  };
}

const params = extra => ({
  auth: { meta: { kind: 'chat', refs: { chatId: 'chat-1' }, identityMode: 'default' } },
  user: { id: 'ada', groups: ['users'] },
  message: 'use the 2025 numbers',
  mode: 'steer',
  ...extra
});

describe('sendSteer', () => {
  it('records a message no answer took, for the human-events route', async () => {
    const { appended, deps } = fakes(null);
    const sent = await sendSteer('chat-run-1', params(), deps);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.kind, 'steer');
    assert.deepEqual([sent.id, sent.effect, sent.seq], [null, null, 1]);
  });

  it('records nothing for a message no answer took, for the messages route', async () => {
    const { appended, routes, deps } = fakes(null);
    const sent = await sendSteer('chat-run-1', params({ recordUnrouted: false }), deps);
    assert.equal(routes.length, 1);
    assert.deepEqual(appended, []);
    assert.deepEqual([sent.id, sent.effect, sent.seq], [null, null, null]);
  });

  it('records a message an answer took, with its id, for the messages route', async () => {
    const { appended, routes, deps } = fakes('queued');
    const sent = await sendSteer(
      'chat-run-1',
      params({ recordUnrouted: false, mode: 'afterwards' }),
      deps
    );
    assert.equal(routes[0].recordedBefore, 0);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.steerId, sent.id);
    assert.equal(appended[0].data.mode, 'afterwards');
    assert.equal(sent.effect, 'steer_queued');
    assert.equal(sent.seq, 1);
  });

  it('drops the stored message when its record fails, so it is never read later', async () => {
    const { deps } = fakes(null);
    const claims = [];
    deps.chatOf = async () => null;
    deps.store = {
      record: async ({ id }) => ({ id }),
      claim: async (chatId, id, decision) => {
        claims.push({ chatId, id, ...decision });
        return { won: true };
      }
    };
    deps.log.isJournalDeleted = async () => true;
    deps.log.appendRecovered = async () => null;
    await assert.rejects(() => sendSteer('chat-run-gone', params(), deps), {
      code: 'JOURNAL_NOT_KEPT'
    });
    assert.equal(claims.length, 1);
    assert.equal(claims[0].outcome, 'drop');
    assert.equal(claims[0].by, 'steering:failed');
  });

  it('drops the stored message when its relay fails', async () => {
    const { deps } = fakes(null);
    const claims = [];
    deps.chatOf = async () => null;
    deps.store = {
      record: async ({ id }) => ({ id }),
      claim: async (chatId, id, decision) => {
        claims.push(decision.outcome);
        return { won: true };
      }
    };
    deps.route = async () => {
      throw new Error('bus down');
    };
    await assert.rejects(
      () => sendSteer('chat-run-1', params({ recordUnrouted: false }), deps),
      /bus down/
    );
    assert.deepEqual(claims, ['drop']);
  });
});
