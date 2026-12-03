// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat resume with the shipped settings (#3777, PR `chat-jobs-default-on`):
 * `platform.runs.chatJobs` is on by default, so on a fresh installation an
 * answer in a kept chat continues after the server died in the middle of it.
 * The two ways back are checked on the same kill:
 *
 * - **Fresh installation.** The seed sets neither switch. `kill -9` while the
 *   answer streams and a restart give one whole answer, one resume marker and
 *   never "interrupted".
 * - **`chatJobs: false`, set by an admin.** The value is kept: the answer ran in
 *   the memory of the process that died and ends as interrupted, as in v5.7.2;
 *   nothing is stored as a run and the model is not asked again.
 * - **Only the kill switch `chatOnRunService: false`.** The same v5.7.2 path,
 *   although `chatJobs` is not set and its default is on.
 *
 * The answers of the last two are settled when the chat is read, once the
 * person comes back: the restart starts with its clock ahead, past the grace a
 * running chat gets (`chatRecovery.INTERRUPTED_RUN_GRACE_MS`), instead of
 * sleeping through it.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CASE_TIMEOUT_MS, SETUP_TIMEOUT_MS, TOOLS_APP, startStack, until } from './harness.mjs';

const CASE = { timeout: CASE_TIMEOUT_MS };

/** The slow answer: twelve words, 300 ms apart; the server dies after ten chunks. */
const SLOW = 'e2e-slow:300:12';
const KILL_POINT = 'mid-model-stream@10';
const WHOLE_ANSWER = Array.from({ length: 12 }, (_, index) => `slow-${index + 1}`).join(' ');

/** Past the two minutes a chat whose turn claimed it is presumed alive. */
const LATER_MS = 3 * 60 * 1000;

const answersOf = body => (body?.messages || []).filter(message => message.role === 'assistant');

/** The stored runs on disk (`data/run-jobs`). */
function storedRuns(stack) {
  const dir = path.join(stack.contentsPath, 'data', 'run-jobs');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.json')) : [];
}

/**
 * Wait until the server runs chat turns as stored runs: its run executor starts
 * a moment after the server answers, and a turn before that runs in memory.
 */
async function storesTurns(stack, api) {
  await until(
    async () => {
      const before = storedRuns(stack).length;
      // A model call that fails at once: it passes no kill point of the stream.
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

/** All output of the stack's servers so far, across restarts. */
function serverLog(stack) {
  try {
    return fs.readFileSync(stack.logFile, 'utf8');
  } catch {
    return '';
  }
}

/** What a turn says when it starts before the run executor of its process (`chatTurnJob.js`). */
const NO_EXECUTOR = 'No run executor in this process';

/**
 * Wait until the server has started its run executor and said how chat turns
 * run (`logChatJobSwitches`, logged right after `initRunExecutor`). A turn sent
 * before that runs in memory whatever the switches say, so a rollback case
 * that did not wait could not tell "the switch is off" from "too early".
 *
 * @param {Object} stack
 * @param {string} line - The start-up line the switches give
 */
async function switchesDecided(stack, line) {
  await until(() => serverLog(stack).includes(line), {
    what: `the server to say "${line}"`,
    detail: () => stack.logTail()
  });
}

/** The platform settings the stack was seeded with, as the server reads them. */
function platformOf(stack) {
  return JSON.parse(
    fs.readFileSync(path.join(stack.contentsPath, 'config', 'platform.json'), 'utf8')
  );
}

describe('chat resume on a fresh installation', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ killPoint: KILL_POINT });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test(
    'kill -9 in the middle of a slow answer: after the restart one whole answer with one resume marker',
    CASE,
    async () => {
      const runs = platformOf(stack).runs || {};
      assert.equal('chatJobs' in runs, false, 'a fresh installation does not set chatJobs');
      assert.equal('chatOnRunService' in runs, false, 'nor the kill switch');

      const api = await stack.api();
      await storesTurns(stack, api);
      const turn = api.chatTurn(TOOLS_APP, SLOW);
      await stack.waitKilledAt('mid-model-stream');
      const { chatId } = await turn;
      assert.equal((await stack.stub.requests(SLOW)).length, 1);

      await stack.restart();
      const again = await stack.api();
      const chat = await settledChat(stack, chatId, again);
      const answers = answersOf(chat);
      assert.equal(answers.length, 1, 'one answer');
      assert.equal(answers[0].content, WHOLE_ANSWER, 'the whole answer, once');
      assert.equal(answers[0].error ?? null, null, 'never "interrupted"');
      assert.equal((await stack.stub.requests(SLOW)).length, 2, 'the model was asked again');
      const resumes = resumesOf(stack, answers[0].runId);
      assert.deepEqual(
        resumes.map(event => [event.data.attempt, event.data.reason]),
        [[2, 'pickup']],
        'one resume marker'
      );
      assert.equal(answers[0].resumedAfterRestart?.attempt, 2);
    }
  );
});

for (const [label, runs, startLine] of [
  ['chatJobs set to false by an admin', { chatJobs: false }, 'Chat turns run as in-memory jobs'],
  [
    'only the kill switch chatOnRunService: false',
    { chatOnRunService: false },
    'Chat turns run on the v5.7.2 path'
  ]
]) {
  describe(`chat resume with ${label}`, () => {
    /** @type {Awaited<ReturnType<typeof startStack>>} */
    let stack;

    before(
      async () => {
        stack = await startStack({ seed: { platform: { runs } }, killPoint: KILL_POINT });
      },
      { timeout: SETUP_TIMEOUT_MS }
    );
    after(async () => {
      await stack?.stop();
    });

    test('the answer ends as interrupted after the restart, as in v5.7.2', CASE, async () => {
      const api = await stack.api();
      // The executor is up and the switch decided: the turn is in memory because of it.
      await switchesDecided(stack, startLine);
      const turn = api.chatTurn(TOOLS_APP, SLOW);
      await stack.waitKilledAt('mid-model-stream');
      const { chatId } = await turn;
      assert.deepEqual(storedRuns(stack), [], 'the answer ran in memory, not as a stored run');
      assert.equal(
        serverLog(stack).includes(NO_EXECUTOR),
        false,
        'the turn did not run in memory for want of a run executor'
      );

      await stack.restart({ clockAheadMs: LATER_MS });
      const again = await stack.api();
      const chat = await settledChat(stack, chatId, again);
      const answers = answersOf(chat);
      assert.equal(answers.length, 1, 'one answer');
      assert.equal(answers[0].error?.code, 'RUN_INTERRUPTED', JSON.stringify(answers[0]));
      assert.equal(answers[0].resumedAfterRestart ?? null, null, 'no resume marker');
      assert.equal((await stack.stub.requests(SLOW)).length, 1, 'the model was not asked again');
      assert.deepEqual(storedRuns(stack), [], 'nothing was stored as a run');
    });
  });
}
