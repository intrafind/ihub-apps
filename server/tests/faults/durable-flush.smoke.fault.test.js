// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The flush rule (docs/run-ledger.md#the-flush-rule) against a real server
 * that dies. Tagged smoke: the pull request job `faults-smoke` runs it.
 *
 * - **Write in flight.** The server dies when the write tool `e2e_counter_write`
 *   is about to run (`after-tool-start`). The journal on disk holds the call
 *   without a result, and the counter was not written: whoever reads the
 *   journal after the restart knows that the call started. A restart runs
 *   nothing again.
 * - **Mid model stream.** The server dies while the answer streams
 *   (`mid-model-stream`, at the third chunk). The client got no end of the
 *   answer; after the restart the chat does not hold the part that streamed
 *   as an answer, and nothing asks the model again.
 *
 * Resuming such a run after the restart comes with the resume pull request;
 * until then these cases pin what the journal holds when the process ends.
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
  startStack
} from './harness.mjs';

const CASE = { timeout: CASE_TIMEOUT_MS };

/** The run ids of the journals on disk. */
function journalRunIds(stack) {
  const dir = path.join(stack.contentsPath, 'data', 'logs', 'run');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(name => name.endsWith('.jsonl'))
    .map(name => name.slice(0, -'.jsonl'.length));
}

/** The one journal on disk that holds a call of `toolId`. */
function journalWithCall(stack, toolId) {
  const found = journalRunIds(stack)
    .map(runId => ({ runId, events: stack.journal(runId) }))
    .filter(({ events }) =>
      events.some(event => event.type === 'tool/call' && event.data?.toolId === toolId)
    );
  assert.equal(found.length, 1, `one journal holds a call of ${toolId}`);
  return found[0];
}

describe('a write in flight when the server dies', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({
        seed: { features: { chatPersistence: true } },
        killPoint: 'after-tool-start'
      });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('is in the journal on disk before it runs, without a result', CASE, async () => {
    const api = await stack.api();
    const turn = api.chatTurn(TOOLS_APP, `e2e-tool:${COUNTER_WRITE}:{"key":"in-flight"}`);
    await stack.waitKilledAt('after-tool-start');
    await turn;
    assert.equal(stack.counter.count('in-flight'), 0, 'the write did not happen');

    const { runId, events } = journalWithCall(stack, COUNTER_WRITE);
    const call = events.find(event => event.type === 'tool/call');
    assert.deepEqual(call.data.args, { key: 'in-flight' });
    assert.equal(
      events.filter(event => event.type === 'tool/result').length,
      0,
      'no result: the outcome is not known'
    );
    // Everything before the call is there too, in order and without a gap.
    assert.deepEqual(
      events.map(event => event.seq),
      events.map((_event, i) => i + 1)
    );

    await stack.restart();
    await stack.healthy();
    assert.equal(stack.counter.count('in-flight'), 0, 'the restart runs nothing again');
    const kept = stack.journal(runId).filter(event => event.type === 'tool/call');
    assert.equal(kept.length, 1, 'the call is still in the journal');
  });
});

describe('a model answer that streams when the server dies', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({
        seed: { features: { chatPersistence: true } },
        killPoint: 'mid-model-stream@3'
      });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('leaves the part that streamed out of the stored chat', CASE, async () => {
    const api = await stack.api();
    const turn = api.chatTurn(TOOLS_APP, 'e2e-slow:100:6');
    await stack.waitKilledAt('mid-model-stream');
    const { chatId, frames } = await turn;
    assert.equal(
      frames.some(frame => frame.type === 'run/ended'),
      false,
      'the answer did not end'
    );
    assert.equal((await stack.stub.requests('e2e-slow:100:6')).length, 1);

    await stack.restart();
    const again = await stack.api();
    const stored = await stack.readChat(chatId, again);
    assert.equal(stored.status, 200, JSON.stringify(stored.body));
    const answers = (stored.body?.messages || []).filter(message => message.role === 'assistant');
    for (const answer of answers) {
      assert.doesNotMatch(
        String(answer.content || ''),
        /slow-\d/,
        'the part of the answer that streamed is not stored as an answer'
      );
    }
    assert.equal(
      (await stack.stub.requests('e2e-slow:100:6')).length,
      1,
      'the restart does not ask the model again'
    );
  });
});
