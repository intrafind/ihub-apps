// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Takeover across the workers of one server (#3777), on a real server with
 * two workers: chat turns run as stored runs (`platform.runs.chatJobs`), a
 * run shows a sign of life every 5 s and is taken over after 30 s without one
 * (the lowest values `platform.runs` allows).
 *
 * - **SIGSTOP.** The worker that holds a turn whose model call hangs is frozen
 *   past the takeover time. The other worker continues the run (`run/resumed`
 *   with `reason: 'takeover'` and epoch 2) and asks the model again. The
 *   frozen worker is continued afterwards: its own model call returns, its
 *   next write is rejected, it ends its claim as `LEASE_LOST` and the chat
 *   holds one answer.
 * - **SIGTERM.** The worker that holds such a turn is stopped gracefully: it
 *   puts the run back, and the other worker continues it within 5 s.
 * - **Race** (first, while both workers of the start serve). Turns that each
 *   call the counter tool once, sent at the same moment over connections of
 *   their own (so both workers take them): no write runs twice.
 *
 * The holder of a run is read from its claim on disk
 * (`data/run-claims/<runId>__00000001.json`, `workerId` `<boot>:<index>:<pid>`),
 * and signalled by its process id: the harness signals the whole server.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COUNTER_WRITE, SETUP_TIMEOUT_MS, TOOLS_APP, startStack, until } from './harness.mjs';

/** Freezing past the takeover time, the takeover itself and the answer. */
const TAKEOVER_CASE = { timeout: 180_000 };
const CASE = { timeout: 90_000 };

const SEED = {
  features: { chatPersistence: true, scheduledTasks: true },
  platform: { runs: { chatJobs: true, heartbeatMs: 5_000, takeoverMs: 30_000 } }
};

const answersOf = body => (body?.messages || []).filter(message => message.role === 'assistant');

/** The epochs of a run on disk, oldest first. */
function epochsOf(stack, runId) {
  const dir = path.join(stack.contentsPath, 'data', 'run-claims');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(name => new RegExp(`^${runId}__\\d{8}\\.json$`).test(name))
    .sort()
    .map(name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).data);
}

/** The run of a chat whose question is stored, from the stored runs on disk. */
function runOfChat(stack, chatId) {
  const dir = path.join(stack.contentsPath, 'data', 'run-jobs');
  if (!fs.existsSync(dir)) return null;
  for (const name of fs.readdirSync(dir).filter(file => file.endsWith('.json'))) {
    const head = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).data;
    if (head?.recipe?.chatId === chatId) return head.runId;
  }
  return null;
}

const pidOf = workerId => Number(String(workerId).split(':')[2]);

/**
 * The answers of a chat as they are on disk. While a worker is frozen the
 * primary still hands it connections, so the API is not asked then.
 */
function storedAnswers(stack, chatId) {
  return answersOf(stack.stored('chat-messages', chatId));
}

async function settledChat(stack, chatId) {
  let chat = null;
  await until(
    async () => {
      const response = await stack.readChat(chatId);
      chat = response.body;
      return response.status === 200 && chat?.status !== 'running' && answersOf(chat).length > 0;
    },
    { what: 'the chat to hold its answer', detail: () => JSON.stringify(chat).slice(0, 2000) }
  );
  return chat;
}

/** Start a turn whose model call hangs, and find the run and the worker that holds it. */
async function hangingTurn(stack, key) {
  const api = await stack.api();
  const chatId = `fault-takeover-${key}-${Date.now().toString(36)}`;
  const turn = api.chatTurn(TOOLS_APP, `e2e-hang:${key}`, { chatId, ownConnection: true });
  await until(async () => (await stack.stub.requests(`e2e-hang:${key}`)).length === 1, {
    what: 'the model call to hang'
  });
  let runId = null;
  let holder = null;
  await until(
    () => {
      runId = runOfChat(stack, chatId);
      holder = runId ? epochsOf(stack, runId)[0] : null;
      return holder?.state === 'running';
    },
    { what: 'the run to be held' }
  );
  return { turn, chatId, runId, pid: pidOf(holder.workerId) };
}

describe('takeover between the workers of one server', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({ workers: 2, seed: SEED });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('turns sent at the same moment to both workers: no write runs twice', CASE, async () => {
    const api = await stack.api();
    const keys = Array.from({ length: 40 }, (_, index) => `race-${index}`);
    const turns = await Promise.all(
      keys.map(key =>
        api.chatTurn(TOOLS_APP, `e2e-tool:${COUNTER_WRITE}:{"key":"${key}"}`, {
          ownConnection: true
        })
      )
    );
    const answered = turns.filter(turn => !turn.error && turn.status === 200).length;
    assert.ok(answered > 0, 'turns were answered');
    for (const key of keys) {
      assert.ok(stack.counter.count(key) <= 1, `${key} written ${stack.counter.count(key)} times`);
    }
    const writers = new Set(keys.flatMap(key => stack.counter.writers(key)));
    assert.equal(writers.size, 2, 'both workers wrote');
  });

  test(
    'SIGSTOP past the takeover time: the other worker continues; the frozen one writes nothing when it continues',
    TAKEOVER_CASE,
    async () => {
      const { turn, chatId, runId, pid } = await hangingTurn(stack, 'frozen');
      process.kill(pid, 'SIGSTOP');
      let continued = false;
      try {
        await until(
          () => {
            const epochs = epochsOf(stack, runId);
            return epochs.length >= 2 && epochs[1].reason === 'takeover';
          },
          { what: 'the run to be taken over', timeoutMs: 90_000, detail: () => stack.logTail() }
        );
        // The worker that continued asks the model again.
        await until(async () => (await stack.stub.requests('e2e-hang:frozen')).length === 2, {
          what: 'the model to be asked again'
        });
        await stack.stub.release('frozen');
        await until(() => epochsOf(stack, runId)[1]?.state === 'done', {
          what: 'the worker that continued to end the run',
          detail: () => JSON.stringify(epochsOf(stack, runId))
        });
        await until(() => storedAnswers(stack, chatId).length > 0, {
          what: 'the answer on disk'
        });
        const stored = storedAnswers(stack, chatId);
        assert.equal(stored.length, 1, 'one answer');
        const before = stored[0];
        assert.equal(before.id, `${runId}-answer`);
        // The frozen worker continues: its call returns, its next write is rejected.
        process.kill(pid, 'SIGCONT');
        continued = true;
        await until(() => epochsOf(stack, runId)[0]?.endState?.code === 'LEASE_LOST', {
          what: 'the old holder to stop at its next chokepoint',
          detail: () => JSON.stringify(epochsOf(stack, runId))
        });
        const chat = await settledChat(stack, chatId);
        const after = answersOf(chat);
        assert.equal(after.length, 1, 'still one answer');
        assert.equal(after[0].content, before.content, 'byte-equal');
        const epochs = epochsOf(stack, runId);
        assert.equal(epochs.length, 2);
        assert.equal(epochs[1].state, 'done', 'the job ended as the new holder says');
        const resumed = stack
          .journal(runId)
          .filter(event => event.type === 'run/resumed' && event.data?.reason === 'takeover');
        assert.deepEqual(
          resumed.map(event => event.epoch),
          [2]
        );
      } finally {
        if (!continued) process.kill(pid, 'SIGCONT');
        await stack.stub.releaseAll().catch(() => {});
        await turn.catch(() => null);
      }
    }
  );

  test(
    'SIGTERM to the worker that holds a run: the other worker continues it within 5 s',
    CASE,
    async () => {
      const { turn, chatId, runId, pid } = await hangingTurn(stack, 'term');
      const stoppedAt = Date.now();
      process.kill(pid, 'SIGTERM');
      try {
        await until(async () => (await stack.stub.requests('e2e-hang:term')).length === 2, {
          what: 'another worker to ask the model again',
          timeoutMs: 30_000
        });
        const elapsedMs = Date.now() - stoppedAt;
        assert.ok(elapsedMs <= 5_000, `continued after ${elapsedMs} ms`);
        await stack.stub.release('term');
        const chat = await settledChat(stack, chatId);
        assert.equal(answersOf(chat).length, 1, 'one answer');
        await until(() => epochsOf(stack, runId).at(-1)?.state === 'done', {
          what: 'the run to end',
          detail: () => JSON.stringify(epochsOf(stack, runId))
        });
        const epochs = epochsOf(stack, runId);
        assert.equal(epochs[0].state, 'released', 'put back by the worker that stopped');
        await stack.healthy();
      } finally {
        await stack.stub.releaseAll().catch(() => {});
        await turn.catch(() => null);
      }
    }
  );
});
