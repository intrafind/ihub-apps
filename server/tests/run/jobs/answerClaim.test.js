// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The fence of the chat lock sections and the answer claim
 * (`services/chat/chatAnswerClaim.js`, `services/run/jobs/fencing.js`),
 * driven against a real `ChatRepository` and a real `JobStore` over one
 * filesystem storage provider.
 *
 * Two holders of one run: epoch 1 (the old holder, taken over while it stood
 * still) and epoch 2 (the one that continued it). Each stores the answer in
 * the async context of its own hold, as the executor runs a host. The
 * journal is a fixed list of records: the old holder's answer, flushed with
 * its epoch, and the end of its run.
 *
 * Covered: a holder that was taken over stores nothing in either section; the
 * old holder paused after `assertHolder` and before it writes (and, the
 * second case, before it creates the answer claim) while the new holder
 * stores the answer: the chat holds one assistant message, byte-equal before
 * and after the late write, and it is the record `<runId>__answer` names.
 *
 * Run: node --test server/tests/run/jobs/answerClaim.test.js
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../../../storage/providers/filesystem/index.js';
import { ChatRepository } from '../../../services/chat/ChatRepository.js';
import { settleAssistantTurn, settleUserTurn } from '../../../services/chat/chatMaterializer.js';
import {
  answerMessageIdOf,
  answerRecordOf,
  summaryOfAnswer
} from '../../../services/chat/chatAnswerClaim.js';
import { answerOfRecord } from '../../../services/run/jobs/resume.js';
import { JobStore } from '../../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../../services/run/jobs/jobSeal.js';
import { Hold, HolderUnknownError, runWithHold } from '../../../services/run/jobs/fencing.js';
import { ChatHost } from '../../../services/run/hosts/ChatHost.js';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import { stalledWriter } from '../../helpers/stalledWriter.js';

const KEY = '56'.repeat(32);
const OWNER = 'ada';
const A = 'bootq:0:5101';
const B = 'bootq:1:5102';
const ANSWER = 'The answer of the old holder, flushed before its pause.';

function quietLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

/** The journal: the old holder's answer and the end of its run, with epoch 1. */
function journalOf(runId) {
  const at = new Date().toISOString();
  return [
    { seq: 1, ts: at, runId, type: RUN_LOG_EVENTS.RUN_START, data: {}, epoch: 1 },
    {
      seq: 2,
      ts: at,
      runId,
      type: RUN_LOG_EVENTS.MESSAGE_ASSISTANT,
      data: { step: 0, content: ANSWER, toolCalls: [], finishReason: 'stop' },
      epoch: 1
    },
    {
      seq: 3,
      ts: at,
      runId,
      type: RUN_LOG_EVENTS.RUN_END,
      data: { status: 'completed', finishReason: 'stop' },
      epoch: 1
    }
  ];
}

/** A run ledger over a fixed journal. */
function ledgerOf(events) {
  return {
    isEnabled: () => true,
    flushRun: async () => true,
    readEvents: async (_runId, { afterSeq = 0 } = {}) => events.filter(e => e.seq > afterSeq)
  };
}

async function withStack(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-answer-claim-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const repository = new ChatRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quietLogger()
  });
  const store = new JobStore({
    documents: provider.documents,
    seal: createJobSeal({ keySource: () => KEY }),
    onIntegrity: () => {}
  });
  try {
    await fn({ repository, store });
  } finally {
    await provider.shutdown();
    await fs.rm(baseDir, { recursive: true, force: true });
  }
}

let sequence = 0;

/** A chat with the question of a run, and the run's job claimed by A (epoch 1). */
async function setUp({ repository, store }) {
  sequence += 1;
  const runId = `answer-run-${sequence}`;
  const chatId = `answer-chat-${sequence}`;
  await settleUserTurn({
    repository,
    chatId,
    ownerId: OWNER,
    identityMode: 'local',
    appId: 'desk',
    runId,
    content: 'What is the answer?'
  });
  await store.create({
    runId,
    kind: 'chat',
    origin: 'person',
    recipe: { source: 'app', appId: 'desk', chatId },
    principalRef: {
      type: 'user',
      id: OWNER,
      authMode: 'local',
      groups: ['users'],
      capturedAt: new Date().toISOString()
    },
    ownerId: OWNER,
    resumable: true
  });
  const first = await store.claimNext(runId, { reason: 'start', workerId: A });
  assert.equal(first.ok, true);
  return { runId, chatId };
}

/** Another process takes the job over: epoch 2, on the ground `silent`. */
async function takeOver(store, runId) {
  const taken = await store.claimNext(runId, { reason: 'takeover', workerId: B, ground: 'silent' });
  assert.equal(taken.ok, true);
  return taken.handle;
}

function holdOf(store, runId, epoch, pause) {
  return new Hold({ runId, epoch, store, kind: 'chat', ownerId: OWNER, pause });
}

/** Store an answer as the holder of `hold` does. */
function answer(hold, { repository, chatId, runId, runLog, summary }) {
  return runWithHold(hold, () =>
    settleAssistantTurn({
      repository,
      chatId,
      runId,
      summary,
      clientConnected: true,
      runLog
    })
  );
}

const assistantMessagesOf = async (repository, chatId) =>
  (await repository.getMessages(chatId)).messages.filter(m => m.role === 'assistant');

describe("a tainted run's answer record", () => {
  it('carries the taint to the writer that stores it from the journal', () => {
    const record = answerRecordOf({ content: 'Done.', tainted: true });
    assert.equal(record.tainted, true);
    const read = answerOfRecord({
      seq: 4,
      epoch: 1,
      type: RUN_LOG_EVENTS.RUN_END,
      data: { finishReason: 'stop', answer: record }
    });
    assert.equal(read.tainted, true);
    assert.equal(summaryOfAnswer(read).tainted, true);
  });

  it('leaves a clean run clean', () => {
    const record = answerRecordOf({ content: 'Done.' });
    assert.equal('tainted' in record, false);
    assert.equal('tainted' in summaryOfAnswer({ content: 'Done.' }), false);
  });
});

describe('the chat lock sections of a holder that was taken over', () => {
  it('store nothing: no question patch, no answer, no answer claim', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      await takeOver(store, runId);
      const old = holdOf(store, runId, 1);
      const settled = await runWithHold(old, () =>
        settleUserTurn({
          repository,
          chatId,
          ownerId: OWNER,
          runId,
          content: '',
          questionStored: true
        })
      );
      assert.equal(settled.leaseLost, true);
      const stored = await answer(old, {
        repository,
        chatId,
        runId,
        runLog: ledgerOf(journalOf(runId)),
        summary: { status: 'completed', content: 'late answer' }
      });
      assert.equal(stored.leaseLost, true);
      assert.equal(stored.message, null);
      assert.deepEqual(await assistantMessagesOf(repository, chatId), []);
      assert.equal(await store.readAnswerClaim(runId), null);
      assert.ok(old.lost, 'the hold knows it was taken over');
    });
  });
});

describe('the answer claim', () => {
  it('the old holder paused after assertHolder and before it writes: the new holder writes first; one message, byte-equal, the claimed record', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const runLog = ledgerOf(journalOf(runId));
      const stall = stalledWriter({ at: 'answer.beforeWrite' });
      const old = holdOf(store, runId, 1, stall.pause);
      const late = answer(old, {
        repository,
        chatId,
        runId,
        runLog,
        summary: { status: 'completed', content: ANSWER, finishReason: 'stop' }
      });
      await stall.reached;
      // Past the takeover time: another process continues the run. It finds
      // the answer in the journal and has nothing to ask the model.
      await takeOver(store, runId);
      const fresh = holdOf(store, runId, 2);
      const first = await answer(fresh, {
        repository,
        chatId,
        runId,
        runLog,
        summary: { status: 'error', content: '', errorInfo: { code: 'RUN_INTERRUPTED' } }
      });
      assert.equal(first.message?.content, ANSWER);
      const claim = await store.readAnswerClaim(runId);
      assert.equal(claim.epoch, 1, 'the old holder created the claim before its pause');
      assert.equal(claim.recordSeq, 2);
      assert.equal(claim.recordEpoch, 1);
      const before = await assistantMessagesOf(repository, chatId);
      assert.equal(before.length, 1);
      assert.equal(before[0].id, answerMessageIdOf(runId));
      stall.release();
      const lateResult = await late;
      assert.equal(lateResult.skipped, true, 'the late write changes nothing');
      const after = await assistantMessagesOf(repository, chatId);
      assert.equal(after.length, 1);
      assert.equal(Buffer.compare(Buffer.from(after[0].content), Buffer.from(ANSWER)), 0);
      assert.deepEqual(after, before);
    });
  });

  it('the old holder paused before it creates the claim: the new holder creates it, the old create fails and writes the claimed content', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const runLog = ledgerOf(journalOf(runId));
      const stall = stalledWriter({ at: 'answer.beforeClaim' });
      const old = holdOf(store, runId, 1, stall.pause);
      const lost = [];
      const late = answer(old, {
        repository,
        chatId,
        runId,
        runLog,
        summary: { status: 'completed', content: ANSWER, finishReason: 'stop' }
      });
      await stall.reached;
      await takeOver(store, runId);
      const fresh = holdOf(store, runId, 2);
      const first = await answer(fresh, {
        repository,
        chatId,
        runId,
        runLog,
        summary: { status: 'error', content: '', errorInfo: { code: 'RUN_INTERRUPTED' } }
      });
      assert.equal(first.message?.content, ANSWER);
      const claim = await store.readAnswerClaim(runId);
      assert.equal(claim.epoch, 2, 'the new holder created the claim');
      assert.deepEqual([claim.recordSeq, claim.recordEpoch], [2, 1], 'naming the old record');
      const before = await assistantMessagesOf(repository, chatId);
      stall.release();
      const lateResult = await late;
      lost.push(lateResult);
      // The old holder's create failed (the claim still names epoch 2), and
      // what it would store is the claimed content, which is stored already.
      assert.equal((await store.readAnswerClaim(runId)).epoch, 2);
      assert.equal(lateResult.skipped, true);
      const after = await assistantMessagesOf(repository, chatId);
      assert.equal(after.length, 1);
      assert.equal(after[0].content, ANSWER);
      assert.deepEqual(after, before);
    });
  });

  it('a multi-step answer (text, a tool, text) is stored the same whoever writes it: the end record carries it', async () => {
    const FULL = 'Let me look that up.Here is X [1]';
    const multiStep = runId => {
      const at = new Date().toISOString();
      const record = (seq, type, data) => ({ seq, ts: at, runId, type, data, epoch: 1 });
      return [
        record(1, RUN_LOG_EVENTS.RUN_START, {}),
        record(2, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, {
          step: 0,
          content: 'Let me look that up.',
          toolCalls: [{ id: 'c1', name: 'search', arguments: '{}' }],
          finishReason: 'tool_calls'
        }),
        record(3, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, {
          step: 1,
          content: 'Here is X [1]',
          toolCalls: [],
          finishReason: 'stop'
        }),
        // The end carries the answer as the chat stores it (`ChatHost`).
        record(4, RUN_LOG_EVENTS.RUN_END, {
          status: 'completed',
          finishReason: 'stop',
          knowledgeSources: ['src-1'],
          answerBasis: summary.answerBasis,
          answer: answerRecordOf(summary)
        })
      ];
    };
    const summary = {
      status: 'completed',
      content: FULL,
      finishReason: 'stop',
      knowledgeSources: ['src-1'],
      sources: { items: [], queries: ['what is x'] },
      answerBasis: [{ kind: 'web' }],
      structuredOutput: { valid: true, value: { x: 1 } }
    };
    const comparable = message => ({
      content: message.content,
      sources: message.sources ?? null,
      output: message.output ?? null,
      answerBasis: message.answerBasis ?? null,
      finishReason: message.finishReason
    });
    // The holder that produced the answer stores it itself.
    let own;
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      await answer(holdOf(store, runId, 1), {
        repository,
        chatId,
        runId,
        runLog: ledgerOf(multiStep(runId)),
        summary
      });
      [own] = await assistantMessagesOf(repository, chatId);
      assert.equal((await store.readAnswerClaim(runId)).recordSeq, 4, 'the end record is named');
      assert.deepEqual(own.sources, { items: [], queries: ['what is x'] });
      assert.deepEqual(own.output, { x: 1 });
    });
    // It won the claim and stood still; the new holder stores the answer first.
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const runLog = ledgerOf(multiStep(runId));
      const stall = stalledWriter({ at: 'answer.beforeWrite' });
      const old = holdOf(store, runId, 1, stall.pause);
      const late = answer(old, { repository, chatId, runId, runLog, summary });
      await stall.reached;
      await takeOver(store, runId);
      await answer(holdOf(store, runId, 2), {
        repository,
        chatId,
        runId,
        runLog,
        summary: { status: 'error', content: '', errorInfo: { code: 'RUN_INTERRUPTED' } }
      });
      const [stored] = await assistantMessagesOf(repository, chatId);
      assert.equal(stored.content, FULL, "every step's text, not only the last");
      assert.deepEqual(comparable(stored), comparable(own));
      stall.release();
      assert.equal((await late).skipped, true);
      const after = await assistantMessagesOf(repository, chatId);
      assert.equal(after.length, 1);
      assert.deepEqual(comparable(after[0]), comparable(own));
    });
  });

  it('a holder that was never taken over stores its own answer under the derived id, once', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const runLog = ledgerOf(journalOf(runId));
      const hold = holdOf(store, runId, 1);
      const stored = await answer(hold, {
        repository,
        chatId,
        runId,
        runLog,
        summary: { status: 'completed', content: ANSWER, finishReason: 'stop' }
      });
      assert.equal(stored.message.id, answerMessageIdOf(runId));
      const again = await answer(hold, {
        repository,
        chatId,
        runId,
        runLog,
        summary: { status: 'completed', content: ANSWER, finishReason: 'stop' }
      });
      assert.equal(again.skipped, true, 'a second materialisation adds nothing');
      assert.equal((await assistantMessagesOf(repository, chatId)).length, 1);
      // The claim goes with the job.
      await store.delete(runId);
      assert.equal(await store.readAnswerClaim(runId), null);
    });
  });

  it('a paused turn claims nothing: it is not over', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const hold = holdOf(store, runId, 1);
      await answer(hold, {
        repository,
        chatId,
        runId,
        runLog: ledgerOf(journalOf(runId)),
        summary: { status: 'paused', content: '' }
      });
      assert.equal(await store.readAnswerClaim(runId), null);
    });
  });
});

describe('an answer stored while the hold cannot be read', () => {
  /** A hold whose check cannot read the listing; `claimFails` breaks the claim too. */
  function unknownHoldOf(store, runId, { claimFails = false } = {}) {
    const unreadable = {
      highestEpoch: async () => {
        throw new Error('listing unavailable');
      },
      claimAnswer: claimFails
        ? async () => {
            throw new Error('claim unavailable');
          }
        : (...args) => store.claimAnswer(...args)
    };
    return new Hold({
      runId,
      epoch: 1,
      store: unreadable,
      kind: 'chat',
      ownerId: OWNER,
      retryMs: 0
    });
  }

  it('the completed answer goes to the claim: it is stored and the chat is released', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const stored = await answer(unknownHoldOf(store, runId), {
        repository,
        chatId,
        runId,
        runLog: ledgerOf(journalOf(runId)),
        summary: { status: 'completed', content: ANSWER, finishReason: 'stop' }
      });
      assert.equal(stored.message?.content, ANSWER);
      assert.equal(stored.message.id, answerMessageIdOf(runId));
      assert.equal(stored.released, true, 'the chat is released');
      assert.equal((await store.readAnswerClaim(runId)).recordSeq, 2, 'the journaled answer');
    });
  });

  it('a crash after the answer was journaled stores the journaled answer, not an error', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const stored = await answer(holdOf(store, runId, 1), {
        repository,
        chatId,
        runId,
        runLog: ledgerOf(journalOf(runId)),
        summary: {
          status: 'error',
          content: '',
          errorInfo: { code: 'INTERNAL_ERROR', message: 'Internal error' }
        }
      });
      assert.equal(stored.message?.content, ANSWER);
      assert.equal(stored.message.id, answerMessageIdOf(runId));
    });
  });

  it('when the claim cannot be made either, nothing is stored', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const stored = await answer(unknownHoldOf(store, runId, { claimFails: true }), {
        repository,
        chatId,
        runId,
        runLog: ledgerOf(journalOf(runId)),
        summary: { status: 'completed', content: ANSWER, finishReason: 'stop' }
      });
      assert.equal(stored.skipped, true);
      assert.equal(stored.released, false);
      assert.deepEqual(await assistantMessagesOf(repository, chatId), []);
    });
  });
});

describe('a chat turn that crashed on an unknown hold', () => {
  it('stores no error answer and keeps the chat for the holder that continues the run', async () => {
    await withStack(async ({ repository, store }) => {
      const { runId, chatId } = await setUp({ repository, store });
      const ends = [];
      const host = new ChatHost({
        runLog: ledgerOf(journalOf(runId)),
        _endLedgerRun: (id, end) => ends.push([id, end.status])
      });
      const turn = {
        persist: { repository },
        chatId,
        runId,
        startedAt: Date.now(),
        stream: { emit: () => null },
        leftover: { takerFor: () => null }
      };
      await host._crashed(
        turn,
        new HolderUnknownError({ runId, epoch: 1, point: 'materializeAssistantTurn' })
      );
      assert.deepEqual(await assistantMessagesOf(repository, chatId), []);
      const chat = await repository.getChat(chatId);
      assert.equal(chat.activeRunId, runId, 'the chat still names the run');
    });
  });
});
