// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An app turn of the inference API tells the turn whether the request
 * replays the conversation: a turn without its history must not read the
 * chat's earlier checkpoints either.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { executeAppTurn } from '../../services/inference/appTurn.js';

function stubChatService() {
  const calls = [];
  return {
    calls,
    logInteraction: async () => {},
    runTurn: async params => {
      calls.push(params);
      return { status: 'completed' };
    }
  };
}

const prepared = {
  prep: { llmMessages: [] },
  app: { id: 'app' },
  model: { id: 'model' },
  format: null
};

describe('the history of an app turn of the inference API', () => {
  it('is included unless the request says otherwise', async () => {
    const chatService = stubChatService();
    await executeAppTurn({ chatService, prepared, chatId: 'c', runId: 'r', user: {} });
    assert.equal(chatService.calls[0].historyIncluded, true);
  });

  it('reaches the turn as not included when the request replays none', async () => {
    const chatService = stubChatService();
    await executeAppTurn({
      chatService,
      prepared,
      chatId: 'c',
      runId: 'r',
      user: {},
      historyIncluded: false
    });
    assert.equal(chatService.calls[0].historyIncluded, false);
  });
});
