// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `activeRun` of a chat in the chat list (`chatActiveRun`): a running
 * turn that took no claim (the app chat POST with `platform.runs.chatJobs`
 * off) is `running`, also when the chat has an ended claim of an earlier turn.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { chatActiveRun } from '../services/chat/chatRunClaim.js';

function fakeClaims({ active = null, highest = null } = {}) {
  return {
    activeRun: async () => active,
    highest: async () => highest
  };
}

const runningChat = { id: 'chat-1', status: 'running', activeRunId: 'run-new' };

describe('the activeRun of a chat', () => {
  it('is the run of an active claim', async () => {
    const claims = fakeClaims({ active: { runId: 'run-new', state: 'queued' } });
    assert.deepEqual(await chatActiveRun(runningChat, { claims }), {
      runId: 'run-new',
      state: 'queued'
    });
  });

  it('is the run the chat names when the chat has no claim', async () => {
    assert.deepEqual(await chatActiveRun(runningChat, { claims: fakeClaims() }), {
      runId: 'run-new',
      state: 'running'
    });
  });

  it('is the run the chat names when its only claim ended for an earlier run', async () => {
    const claims = fakeClaims({ highest: { data: { runId: 'run-old', ended: true } } });
    assert.deepEqual(await chatActiveRun(runningChat, { claims }), {
      runId: 'run-new',
      state: 'running'
    });
  });

  it('is none while the claim of the run the chat names has ended', async () => {
    const claims = fakeClaims({ highest: { data: { runId: 'run-new', ended: true } } });
    assert.equal(await chatActiveRun(runningChat, { claims }), null);
  });

  it('is none for a chat that is not running', async () => {
    const chat = { ...runningChat, status: 'idle' };
    assert.equal(await chatActiveRun(chat, { claims: fakeClaims() }), null);
  });
});
