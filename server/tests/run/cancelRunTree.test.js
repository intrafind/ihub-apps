// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Stopping a run tree (`services/run/stopRun.js`): whether the run's `meta`
 * is its ledger record is the caller's statement, never inferred from `meta`
 * being given.
 *
 * Run: node --test server/tests/run/cancelRunTree.test.js
 */
import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import runLog from '../../services/loop/RunLog.js';
import { cancelRunTree } from '../../services/run/stopRun.js';

/** A run executor whose job for every run has already ended, with no runs below it. */
const endedJobExecutor = () => {
  const cancels = [];
  return {
    cancels,
    store: { read: async () => ({ state: 'cancelled', head: null }) },
    cancel: async runId => {
      cancels.push(runId);
      return { state: 'cancelled' };
    },
    recipeFor: () => null,
    admission: { snapshot: async () => ({ quotas: [] }) }
  };
};

const chatMeta = { kind: 'chat', refs: { chatId: 'chat-cancel-tree-1' } };
const cause = { by: 'admin' };

describe('cancelRunTree: the ledger option', () => {
  // The chat run has not ended in the ledger and no other run is bound to its
  // stream: a run handed to `stopRun` gets its chat aborted.
  before(() => {
    mock.method(runLog, 'hasEnded', async () => false);
    mock.method(runLog, 'getRunMeta', () => null);
  });
  after(() => mock.restoreAll());

  it('defaults to no ledger record: an ended chat job without one aborts nothing', async () => {
    const executor = endedJobExecutor();
    const outcome = await cancelRunTree('run-cancel-tree-1', chatMeta, cause, { executor });
    // Taken for a recorded run, the chat's stop would abort whatever the chat
    // runs now, and report `chat_aborted`.
    assert.equal(outcome.effect, null);
    assert.equal(outcome.job?.state, 'cancelled');
    assert.deepEqual(outcome.children, []);
  });

  it('a caller that read the ledger passes ledger: true and the run is left to stopRun', async () => {
    const executor = endedJobExecutor();
    const outcome = await cancelRunTree('run-cancel-tree-2', chatMeta, cause, {
      executor,
      ledger: true
    });
    assert.equal(outcome.effect, 'chat_aborted');
  });
});
