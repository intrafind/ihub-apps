// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A write whose outcome is unknown (docs/background-runs.md) against a real
 * server that dies, with chat turns as stored runs (`platform.runs.chatJobs`
 * on). The kill-table row "write tool started, no result" of #3777:
 *
 * - The server dies inside the write tool after the counter was written and
 *   before the tool returned (`e2e-counter-after-write`): the write happened,
 *   and nothing in iHub knows it.
 * - The next start picks the turn up and does not repeat the write: the
 *   counter stays at 1, and the run ends as needs attention, naming the call.
 *   The chat's answer says so and carries what the run needs (ids only).
 * - An admin may not choose "Run again" for the user's run (403); the owner
 *   may. The new run in the same chat runs the write once more under a new
 *   call id: the counter is 2, and the evidence record of the new answer links
 *   the new call to the one with the unknown outcome. A second "Run again" is
 *   refused.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CASE_TIMEOUT_MS,
  COUNTER_WRITE,
  SETUP_TIMEOUT_MS,
  TOOLS_APP,
  USER,
  startStack,
  until
} from './harness.mjs';

const CASE = { timeout: CASE_TIMEOUT_MS };

/** Chat turns run as stored runs, which the next start can continue. */
const SEED = {
  features: { chatPersistence: true },
  platform: { runs: { chatJobs: true } }
};

const answersOf = body => (body?.messages || []).filter(message => message.role === 'assistant');

/** The stored runs on disk (`data/run-jobs`). */
function storedRuns(stack) {
  const dir = path.join(stack.contentsPath, 'data', 'run-jobs');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.json')) : [];
}

/** Wait until the server runs chat turns as stored runs (see resume.fault.test.js). */
async function storesTurns(stack, api) {
  await until(
    async () => {
      const before = storedRuns(stack).length;
      await api.chatTurn(TOOLS_APP, 'warm up e2e-fail');
      return storedRuns(stack).length > before;
    },
    { what: 'chat turns to run as stored runs' }
  );
}

describe('a write whose server dies after it wrote and before it returned', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ seed: SEED, killPoint: 'e2e-counter-after-write' });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test(
    'is not repeated by the server; the owner runs it again once, and the evidence links both',
    CASE,
    async () => {
      const user = await stack.api(USER);
      await storesTurns(stack, user);
      const turn = user.chatTurn(TOOLS_APP, `e2e-tool:${COUNTER_WRITE}:{"key":"unknown"}`);
      await stack.waitKilledAt('e2e-counter-after-write');
      const { chatId } = await turn;
      assert.equal(stack.counter.count('unknown'), 1, 'the write happened');

      await stack.restart();
      const owner = await stack.api(USER);
      let stopped = null;
      await until(
        async () => {
          const chat = (await stack.readChat(chatId, owner)).body;
          stopped =
            answersOf(chat).find(answer => answer.error?.code === 'UNKNOWN_OUTCOME') || null;
          return Boolean(stopped);
        },
        { what: 'the run to stop at the write', detail: () => JSON.stringify(stopped) }
      );
      assert.equal(stack.counter.count('unknown'), 1, 'the server did not repeat the write');
      const [need] = stopped.error.needs;
      assert.equal(need.kind, 'unknown_outcome');
      assert.equal(need.toolId, COUNTER_WRITE);
      assert.equal(JSON.stringify(stopped.error).includes('"key"'), false, 'ids only');

      // The answer is stored a moment before the run's end is.
      let run = null;
      await until(
        async () => {
          run = await owner.get(`/api/runs/${encodeURIComponent(stopped.runId)}`);
          return run.status === 200 && run.body.state === 'needs_attention';
        },
        { what: 'the run to need attention', detail: () => JSON.stringify(run?.body) }
      );
      const [card] = run.body.attention;
      assert.equal(card.callId, need.callId, 'the run names the call');
      assert.deepEqual(card.inFlight.args, { key: 'unknown' });
      assert.deepEqual(
        card.actions.map(action => action.id),
        ['leaveAsIs', 'runAgain']
      );

      // The default admin is not the owner: no choice in the user's name.
      const admin = await stack.api();
      const refused = await admin.post(
        `/api/runs/${encodeURIComponent(stopped.runId)}/_run-again`,
        {
          callId: need.callId
        }
      );
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(stack.counter.count('unknown'), 1);

      const again = await owner.post(`/api/runs/${encodeURIComponent(stopped.runId)}/_run-again`, {
        callId: need.callId
      });
      assert.equal(again.status, 202, JSON.stringify(again.body));
      const newRunId = again.body.runId;
      let answer = null;
      await until(
        async () => {
          const chat = (await stack.readChat(chatId, owner)).body;
          answer = answersOf(chat).find(entry => entry.runId === newRunId) || null;
          return Boolean(answer) && chat?.status !== 'running';
        },
        { what: 'the new run to answer', detail: () => JSON.stringify(answer) }
      );
      assert.match(String(answer.content), /E2E tool result seen/);
      assert.equal(stack.counter.count('unknown'), 2, 'run again once, on the owner’s choice');

      // The journal and the evidence record of the new answer link both calls.
      const rerun = stack.journal(newRunId).find(event => event.type === 'run/rerun');
      assert.equal(rerun?.data?.of?.runId, stopped.runId);
      assert.equal(rerun?.data?.of?.callId, need.callId);
      assert.notEqual(rerun.data.callId, need.callId, 'a new call id');
      let record = null;
      await until(
        async () => {
          const res = await owner.get(
            `/api/chats/${encodeURIComponent(chatId)}/evidence/${encodeURIComponent(answer.id)}`
          );
          record = res.status === 200 ? res.body : null;
          return Boolean(record);
        },
        { what: 'the evidence record of the new answer', detail: () => JSON.stringify(record) }
      );
      assert.deepEqual(
        record.reruns?.map(entry => [entry.callId, entry.of.runId, entry.of.callId]),
        [[rerun.data.callId, stopped.runId, need.callId]]
      );
      assert.ok(
        record.toolCalls?.some(call => call.callId === rerun.data.callId),
        'the new call is in the record'
      );

      const twice = await owner.post(`/api/runs/${encodeURIComponent(stopped.runId)}/_run-again`, {
        callId: need.callId
      });
      assert.equal(twice.status, 409);
      assert.equal(twice.body.code, 'RUN_AGAIN_NOT_AVAILABLE');
      assert.equal(stack.counter.count('unknown'), 2);
    }
  );
});
