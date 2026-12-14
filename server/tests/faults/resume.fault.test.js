// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Resume after a restart (docs/run-ledger.md#resume-after-a-restart) against a
 * real server that dies, with chat turns as stored runs
 * (`platform.runs.chatJobs` on). The kill table of #3777:
 *
 * - **Mid model stream.** The server dies while the answer streams. The next
 *   start picks the turn up as attempt 2: the model is asked again, and the
 *   chat holds one answer, the whole one, never "interrupted" first.
 * - **Result stored.** The server dies after the write's result was recorded.
 *   The next start uses the result: the write is not repeated (the counter is
 *   1) and the turn ends with its answer.
 * - **Approval pause.** The server dies when a turn paused for an approval.
 *   After the restart the approval is still pending, and nothing ran.
 * - **SIGTERM.** A graceful stop while the model call hangs puts the turn back;
 *   the next start continues it with the attempt kept, and the chat holds one
 *   answer.
 * - **A scheduled run** killed while its model streams continues after the
 *   restart and ends as succeeded (the behaviour change of this pull request).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CASE_TIMEOUT_MS,
  COUNTER_WRITE,
  MODELS,
  SETUP_TIMEOUT_MS,
  TOOLS_APP,
  startStack,
  until
} from './harness.mjs';

const CASE = { timeout: CASE_TIMEOUT_MS };

/** Chat turns run as stored runs, which the next start can continue. */
const SEED = {
  features: { chatPersistence: true, scheduledTasks: true },
  platform: { runs: { chatJobs: true } }
};

const answersOf = body => (body?.messages || []).filter(message => message.role === 'assistant');

/** The stored runs on disk (`data/run-jobs`). */
function storedRuns(stack) {
  const dir = path.join(stack.contentsPath, 'data', 'run-jobs');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.json')) : [];
}

/**
 * Wait until the server runs chat turns as stored runs: its run executor
 * starts a moment after the server answers, and a turn before that runs in
 * memory (and could not be continued). A short turn is sent until one is
 * stored (`chatTurnJob.js` runs a turn in memory while there is no executor).
 */
async function storesTurns(stack, api) {
  await until(
    async () => {
      const before = storedRuns(stack).length;
      // A model call that fails at once: it streams nothing, so it passes no
      // kill point of the stream, and its run is stored all the same.
      await api.chatTurn(TOOLS_APP, 'warm up e2e-fail');
      return storedRuns(stack).length > before;
    },
    { what: 'chat turns to run as stored runs' }
  );
}

/** Wait until the chat holds an answer that is not loading, and return the chat. */
async function settledChat(stack, chatId, api) {
  let chat = null;
  await until(
    async () => {
      const response = await stack.readChat(chatId, api);
      chat = response.body;
      return response.status === 200 && chat?.status !== 'running' && answersOf(chat).length > 0;
    },
    { what: 'the chat to hold its answer', detail: () => JSON.stringify(chat).slice(0, 2000) }
  );
  return chat;
}

/** The `run/resumed` events of a run's journal that say it continued after a restart. */
function resumesOf(stack, runId) {
  return stack
    .journal(runId)
    .filter(event => event.type === 'run/resumed' && Number.isInteger(event.data?.attempt));
}

describe('a turn whose server dies while the answer streams', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ seed: SEED, killPoint: 'mid-model-stream@10' });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test(
    'continues after the restart: the model is asked again, one whole answer',
    CASE,
    async () => {
      const api = await stack.api();
      await storesTurns(stack, api);
      // Long enough for the journal's 2 s batch to reach the disk: the next start
      // rebuilds the transcript from it.
      const turn = api.chatTurn(TOOLS_APP, 'e2e-slow:300:12');
      await stack.waitKilledAt('mid-model-stream');
      const { chatId } = await turn;
      assert.equal((await stack.stub.requests('e2e-slow:300:12')).length, 1);

      await stack.restart();
      const again = await stack.api();
      const chat = await settledChat(stack, chatId, again);
      const answers = answersOf(chat);
      assert.equal(answers.length, 1, 'one answer');
      assert.equal(
        answers[0].content,
        Array.from({ length: 12 }, (_, index) => `slow-${index + 1}`).join(' '),
        'the whole answer, once'
      );
      assert.equal(answers[0].error ?? null, null, 'never "interrupted"');
      const requests = await stack.stub.requests('e2e-slow:300:12');
      assert.equal(requests.length, 2, 'the model call was made again');
      assert.deepEqual(
        requests[1].body?.messages ?? requests[1].messages,
        requests[0].body?.messages ?? requests[0].messages,
        'with the same messages'
      );
      const resumes = resumesOf(stack, answers[0].runId);
      assert.deepEqual(
        resumes.map(event => [event.data.attempt, event.data.reason]),
        [[2, 'pickup']],
        'one resume, as attempt 2'
      );
      // The marker is stored with the answer: it shows after a reload too.
      assert.equal(answers[0].resumedAfterRestart?.attempt, 2);
      assert.equal(answers[0].resumedAfterRestart?.reason, 'pickup');
    }
  );
});

describe('a turn whose server dies after the result of its write was stored', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ seed: SEED, killPoint: 'after-result-stored' });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('uses the stored result: the write is not repeated and the turn answers', CASE, async () => {
    const api = await stack.api();
    await storesTurns(stack, api);
    const turn = api.chatTurn(TOOLS_APP, `e2e-tool:${COUNTER_WRITE}:{"key":"stored"}`);
    await stack.waitKilledAt('after-result-stored');
    const { chatId } = await turn;
    assert.equal(stack.counter.count('stored'), 1);

    await stack.restart();
    const again = await stack.api();
    const chat = await settledChat(stack, chatId, again);
    const answers = answersOf(chat);
    assert.equal(answers.length, 1);
    assert.match(String(answers[0].content), /E2E tool result seen/);
    assert.equal(stack.counter.count('stored'), 1, 'no re-run');
  });
});

describe('a turn whose server dies when it paused for an approval', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ seed: SEED, killPoint: 'approval-pause' });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('is still pending after the restart, and nothing ran', CASE, async () => {
    const api = await stack.api();
    await storesTurns(stack, api);
    const turn = api.chatTurn('e2e-approval', `e2e-tool:${COUNTER_WRITE}:{"key":"approval"}`, {
      extra: { toolApprovalCapable: true }
    });
    await stack.waitKilledAt('approval-pause');
    const { chatId } = await turn;

    await stack.restart();
    const again = await stack.api();
    // The approval kept with the chat names a pending interaction (on disk, as
    // the next start finds it).
    let chat = null;
    let interaction = null;
    await until(
      async () => {
        chat = stack.stored('chats', chatId);
        const id = chat?.toolApproval?.pending?.interactionId;
        interaction = id ? stack.stored('interactions', id) : null;
        return chat?.status !== 'running' && interaction?.status === 'pending';
      },
      {
        what: 'the approval to be pending after the restart',
        detail: () => JSON.stringify({ chat, interaction }).slice(0, 2000)
      }
    );
    const stored = (await stack.readChat(chatId, again)).body;
    for (const answer of answersOf(stored)) {
      assert.notEqual(answer.error?.code, 'RUN_INTERRUPTED', 'not "interrupted"');
    }
    assert.equal(stack.counter.count('approval'), 0, 'nothing ran');
  });
});

describe('a turn whose server is stopped gracefully (SIGTERM) while the model call hangs', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ seed: SEED });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('is put back and continued by the next start, with one answer', CASE, async () => {
    const api = await stack.api();
    await storesTurns(stack, api);
    const turn = api.chatTurn(TOOLS_APP, 'e2e-hang:sigterm');
    await until(async () => (await stack.stub.requests('e2e-hang:sigterm')).length === 1, {
      what: 'the model call to hang'
    });
    await stack.restart({ signal: 'SIGTERM' });
    const { chatId } = await turn;
    // The next start asks the model again; the test lets that call end.
    await until(async () => (await stack.stub.requests('e2e-hang:sigterm')).length === 2, {
      what: 'the model to be asked again'
    });
    await stack.stub.release('sigterm');
    const again = await stack.api();
    const chat = await settledChat(stack, chatId, again);
    const answers = answersOf(chat);
    assert.equal(answers.length, 1, 'one answer');
    assert.equal(answers[0].error ?? null, null);
    const resumes = resumesOf(stack, answers[0].runId);
    assert.deepEqual(
      resumes.map(event => [event.data.attempt, event.data.reason]),
      [[1, 'pickup']],
      'a shutdown keeps the attempt'
    );
  });
});

describe('a scheduled run whose server dies while the model streams', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ seed: SEED, killPoint: 'mid-model-stream@3' });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('continues after the restart instead of failing', CASE, async () => {
    const api = await stack.api();
    const created = await api.post('/api/scheduled-tasks', {
      name: 'Slow',
      instructions: 'e2e-slow:50:5',
      appId: TOOLS_APP,
      modelId: MODELS.tools,
      schedule: { type: 'manual' },
      notify: 'never'
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const taskId = created.body.id;
    const started = await api.post(`/api/scheduled-tasks/${taskId}/_run`, {});
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.id;
    await stack.waitKilledAt('mid-model-stream');

    await stack.restart();
    const again = await stack.api();
    let run = null;
    await until(
      async () => {
        const response = await again.get(`/api/scheduled-tasks/${taskId}/runs/${runId}`);
        run = response.body?.run || response.body;
        return ['succeeded', 'failed', 'cancelled'].includes(run?.status);
      },
      { what: 'the run to end', detail: () => JSON.stringify(run) }
    );
    assert.equal(run.status, 'succeeded', JSON.stringify(run.reason));
    assert.equal((await stack.stub.requests('e2e-slow:50:5')).length, 2);
    // Its chat holds the question once and one answer.
    const chat = (await stack.readChat(run.chatId, again)).body;
    const questions = (chat?.messages || []).filter(message => message.role === 'user');
    assert.equal(questions.length, 1, 'the question once');
    assert.equal(answersOf(chat).length, 1, 'one answer');
    assert.equal(answersOf(chat)[0].resumedAfterRestart?.attempt, 2);
  });
});
