// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Takeover across the workers of one server (#3777), on a real server with
 * two workers: chat turns run as stored runs (`platform.runs.chatJobs`), a
 * run shows a sign of life every 5 s and is taken over after 30 s without one
 * (the lowest values `platform.runs` allows).
 *
 * - **SIGSTOP.** The worker that holds a turn whose model call waits (and
 *   then calls the write tool) is frozen past the takeover time. The other
 *   worker continues the run (`run/resumed` with `reason: 'takeover'` and
 *   epoch 2), asks the model again and runs the write. The frozen worker is
 *   continued afterwards: its own model call returns, its next check fails,
 *   it writes nothing into the epochs and the write counter shows only the
 *   new holder; its late journal records are left out of what a further
 *   resume reads, the run's summary keeps the new holder's end, and the chat
 *   holds one answer.
 * - **SIGTERM.** The worker that holds such a turn is stopped gracefully: it
 *   puts the run back, and the other worker continues it within 5 s.
 * - **Race** (first, while both workers of the start serve). Turns that each
 *   call the counter tool once, sent at the same moment over connections of
 *   their own (so both workers take them): no write runs twice, and every
 *   answered turn wrote once.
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
import { dropLateRecords } from '../../services/run/jobs/fencing.js';
import { finalAnswerRecord } from '../../services/run/jobs/resume.js';
import { byCodeUnit } from '../golden/byCodeUnit.js';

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
    .sort(byCodeUnit)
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

/** The run of a chat once it is held, and the process id of its holder. */
async function heldRun(stack, chatId) {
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
  return { runId, pid: pidOf(holder.workerId) };
}

/** Start a turn whose model call hangs, and find the run and the worker that holds it. */
async function hangingTurn(stack, key) {
  const api = await stack.api();
  const chatId = `fault-takeover-${key}-${Date.now().toString(36)}`;
  const turn = api.chatTurn(TOOLS_APP, `e2e-hang:${key}`, { chatId, ownConnection: true });
  await until(async () => (await stack.stub.requests(`e2e-hang:${key}`)).length === 1, {
    what: 'the model call to hang'
  });
  return { turn, chatId, ...(await heldRun(stack, chatId)) };
}

/**
 * Start a turn whose model call waits for a release and then calls the write
 * tool once (`hold-then-call`), and find the run and the worker that holds it.
 */
async function heldWriteTurn(stack, key) {
  const api = await stack.api();
  const hold = `${key}-hold`;
  const chatId = `fault-takeover-${key}`;
  const turn = api.chatTurn(
    TOOLS_APP,
    `e2e-script:hold-then-call hold=${hold} tool=${COUNTER_WRITE} args={"key":"${key}"}`,
    { chatId, ownConnection: true }
  );
  await until(async () => (await stack.stub.requests(`hold=${hold}`)).length === 1, {
    what: 'the model call to wait'
  });
  const held = await heldRun(stack, chatId);
  return { turn, chatId, hold, ...held };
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
    // Both workers serve before the race: the second one may still be starting
    // when the server first answers, and until then every turn goes to the other.
    const warm = new Set();
    let warmTurns = 0;
    await until(
      async () => {
        warmTurns += 1;
        const key = `warm-${warmTurns}`;
        await api.chatTurn(TOOLS_APP, `e2e-tool:${COUNTER_WRITE}:{"key":"${key}"}`, {
          ownConnection: true
        });
        for (const writer of stack.counter.writers(key)) warm.add(writer);
        return warm.size >= 2;
      },
      { what: 'a write of each of the two workers', timeoutMs: 60_000 }
    );
    const keys = Array.from({ length: 40 }, (_, index) => `race-${index}`);
    const turns = await Promise.all(
      keys.map(key =>
        api.chatTurn(TOOLS_APP, `e2e-tool:${COUNTER_WRITE}:{"key":"${key}"}`, {
          ownConnection: true
        })
      )
    );
    // A turn whose answer says the model saw the tool's result ran its write.
    const answered = keys.filter(
      (_, index) =>
        !turns[index].error &&
        turns[index].status === 200 &&
        turns[index].answer.includes('E2E tool result seen')
    );
    assert.ok(answered.length > 0, 'turns were answered');
    for (const key of keys) {
      assert.ok(stack.counter.count(key) <= 1, `${key} written ${stack.counter.count(key)} times`);
    }
    for (const key of answered) {
      assert.equal(stack.counter.count(key), 1, `${key}: an answered turn wrote once`);
    }
    const writers = new Set(keys.flatMap(key => stack.counter.writers(key)));
    assert.equal(writers.size, 2, 'both workers wrote');
  });

  test(
    'SIGSTOP past the takeover time: the other worker continues and writes; the frozen one writes nothing when it continues',
    TAKEOVER_CASE,
    async () => {
      const key = `frozen-${Date.now().toString(36)}`;
      const { turn, chatId, runId, pid, hold } = await heldWriteTurn(stack, key);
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
        // The worker that continued asks the model again; both calls wait.
        await until(async () => (await stack.stub.requests(`hold=${hold}`)).length === 2, {
          what: 'the model to be asked again'
        });
        // Released: the model returns the write call to both; only the new
        // holder runs it (the frozen one cannot run anything).
        await stack.stub.release(hold);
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
        assert.equal(stack.counter.count(key), 1, 'the new holder wrote once');
        const [writer] = stack.counter.writers(key);
        assert.notEqual(writer, String(pid), 'the writer is the worker that continued');
        // The frozen worker continues: its call returns, its next check fails
        // and it stops; it writes nothing into the epochs.
        process.kill(pid, 'SIGCONT');
        continued = true;
        await until(() => stack.logTail().includes('ended here without effect'), {
          what: 'the old holder to stop at its next chokepoint',
          detail: () => stack.logTail()
        });
        // Its end reaches the journal as a late record (epoch 1, after the
        // new holder's run/resumed).
        await until(() => dropLateRecords(stack.journal(runId)).late.length > 0, {
          what: "the old holder's late records in the journal",
          detail: () => JSON.stringify(stack.journal(runId).slice(-6))
        });
        const chat = await settledChat(stack, chatId);
        const after = answersOf(chat);
        assert.equal(after.length, 1, 'still one answer');
        assert.equal(after[0].content, before.content, 'byte-equal');
        assert.deepEqual(
          stack.counter.writers(key),
          [writer],
          'the write counter shows only the new holder'
        );
        const epochs = epochsOf(stack, runId);
        assert.equal(epochs.length, 2);
        assert.equal(epochs[0].state, 'running', 'the old holder wrote nothing into its epoch');
        assert.equal(epochs[1].state, 'done', 'the job ended as the new holder says');
        const journal = stack.journal(runId);
        const resumed = journal.filter(
          event => event.type === 'run/resumed' && event.data?.reason === 'takeover'
        );
        assert.deepEqual(
          resumed.map(event => event.epoch),
          [2]
        );
        // A further resume ignores the late records: every epoch-1 record at or
        // after the new holder's first record is left out (its run/resumed, or
        // its run/start when the frozen worker had flushed nothing yet), and
        // the journal reads as the new holder's.
        const { late } = dropLateRecords(journal);
        const from = Math.min(
          ...journal
            .filter(
              event =>
                event.epoch === 2 && (event.type === 'run/start' || event.type === 'run/resumed')
            )
            .map(event => event.seq)
        );
        assert.deepEqual(
          late.map(event => event.seq),
          journal.filter(event => event.epoch === 1 && event.seq >= from).map(event => event.seq),
          JSON.stringify(journal.map(event => [event.seq, event.epoch, event.type]))
        );
        assert.ok(late.every(event => event.epoch === 1));
        const answer = finalAnswerRecord(journal);
        assert.equal(answer?.epoch, 2, "the answer of the journal is the new holder's");
        assert.equal(answer.content, before.content);
        // The run's summary keeps the new holder's end.
        assert.equal(stack.stored('runs', runId)?.status, 'completed');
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
