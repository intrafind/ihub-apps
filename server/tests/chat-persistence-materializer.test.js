// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `chatMaterializer` — the only module that writes chat turns — driven against
 * a real `ChatRepository` over a real filesystem storage provider.
 *
 * A turn is two writes at two moments: the human half when the ledger run
 * starts, the assistant half at the single choke point before it ends. What
 * matters is what is on disk afterwards, so nothing below the materializer is
 * faked. The one exception is the pair of failure tests, which subclass the
 * repository to make a single method throw: the point there is that a storage
 * failure never fails an otherwise fine chat, and there is no portable way to
 * break a real directory (the suite may be running as root).
 *
 * Contract: `CHAT_PERSISTENCE_CONTRACT.md` §6 and §12.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { CHATS_NAMESPACE, ChatRepository } from '../services/chat/ChatRepository.js';
import {
  boundStoredAuthPrompts,
  materializeAssistantTurn,
  materializeUserTurn,
  settleAssistantTurn,
  settleUserTurn
} from '../services/chat/chatMaterializer.js';
import {
  ChatEvidenceRepository,
  evidenceWritesSettled
} from '../services/chat/ChatEvidenceRepository.js';
import { recordChatEvidence } from '../services/chat/evidenceRecord.js';
import configCache from '../configCache.js';
import { chatIsTainted, startsTainted } from '../services/run/chatTaint.js';
import { RUN_LOG_EVENTS } from '../../shared/runEvents.js';

const OWNER = 'user-1';
const CHAT_ID = 'chat-1';
const RUN_ID = 'chat-run-1';

/**
 * A logger that swallows what it is given, so the repository's own warnings do
 * not drown the runner output.
 *
 * @returns {Object}
 */
function quietLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

/**
 * Run `fn` with a repository over a scratch directory of its own.
 *
 * @param {(ctx: {repository: ChatRepository, provider: Object}) => Promise<void>} fn - Test body.
 * @returns {Promise<void>}
 */
async function withRepository(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-mat-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const repository = new ChatRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quietLogger()
  });
  try {
    await fn({ repository, provider });
  } finally {
    await provider.shutdown();
    await fs.rm(baseDir, { recursive: true, force: true });
  }
}

/**
 * Write the human half of a turn with the defaults these tests share.
 *
 * @param {ChatRepository} repository - Repository under test.
 * @param {Object} [overrides] - Fields to override on the call.
 * @returns {Promise<Object|null>} The stored message.
 */
function userTurn(repository, overrides = {}) {
  return materializeUserTurn({
    repository,
    chatId: CHAT_ID,
    ownerId: OWNER,
    identityMode: 'default',
    appId: 'chat',
    modelId: 'gpt-4o',
    runId: RUN_ID,
    content: 'How do I rotate the signing key?',
    ...overrides
  });
}

/**
 * Write the assistant half of a turn with the defaults these tests share.
 *
 * @param {ChatRepository} repository - Repository under test.
 * @param {Object} [summary] - Turn outcome.
 * @param {boolean} [clientConnected=true] - Whether an SSE client was attached.
 * @returns {Promise<Object|null>} The stored message.
 */
function assistantTurn(repository, summary = {}, clientConnected = true) {
  return materializeAssistantTurn({
    repository,
    chatId: CHAT_ID,
    runId: RUN_ID,
    summary: { status: 'success', content: 'Run the rotate script.', ...summary },
    clientConnected
  });
}

describe('chatMaterializer: a complete turn', () => {
  it('the user half creates the chat, marks it busy and stores the message', async () => {
    await withRepository(async ({ repository }) => {
      const message = await userTurn(repository, {
        content: '  Rotate   the\nsigning key  ',
        clientMessageId: 'client-7'
      });

      assert.equal(message.role, 'user');
      assert.equal(message.content, '  Rotate   the\nsigning key  ', 'stored verbatim');
      assert.equal(message.clientMessageId, 'client-7');
      assert.equal(message.runId, RUN_ID);
      assert.ok(Number.isFinite(Date.parse(message.ts)));

      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.ownerId, OWNER);
      assert.equal(chat.identityMode, 'default');
      assert.equal(chat.appId, 'chat');
      assert.equal(chat.modelId, 'gpt-4o');
      assert.equal(chat.status, 'running');
      assert.equal(chat.activeRunId, RUN_ID);
      assert.equal(chat.messageCount, 1);
      assert.equal(chat.title, 'Rotate the signing key');
      assert.equal(chat.hasUnseenActivity, false, 'the sender is demonstrably present');
      assert.deepEqual(chat.runIds, [RUN_ID]);
    });
  });

  it('the assistant half stores the answer and releases the chat', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, {
        finishReason: 'stop',
        usage: { promptTokens: 40, completionTokens: 12, totalTokens: 52 }
      });

      assert.equal(answer.role, 'assistant');
      assert.equal(answer.content, 'Run the rotate script.');
      assert.equal(answer.runId, RUN_ID);
      assert.equal(answer.finishReason, 'stop');
      assert.deepEqual(answer.usage, { promptTokens: 40, completionTokens: 12, totalTokens: 52 });
      assert.equal('error' in answer, false);

      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.status, 'active');
      assert.equal(chat.activeRunId, null);
      assert.equal(chat.messageCount, 2);
      assert.equal(chat.lastMessageAt, answer.ts);

      const { version, messages } = await repository.getMessages(CHAT_ID);
      assert.equal(version, 1);
      assert.deepEqual(
        messages.map(entry => entry.role),
        ['user', 'assistant']
      );
      assert.deepEqual(
        messages.map(entry => entry.runId),
        [RUN_ID, RUN_ID]
      );
    });
  });

  it('keeps the marker of an answer continued after a server restart', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const at = '2026-11-30T10:25:00.000Z';
      const answer = await assistantTurn(repository, {
        finishReason: 'stop',
        resumedAfterRestart: { attempt: 2, reason: 'pickup', at, extra: 'dropped' }
      });
      assert.deepEqual(answer.resumedAfterRestart, { attempt: 2, reason: 'pickup', at });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(messages.at(-1).resumedAfterRestart, { attempt: 2, reason: 'pickup', at });
      // An ordinary answer has none.
      await userTurn(repository, { runId: 'chat-run-plain' });
      const plain = await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-plain',
        summary: { status: 'success', content: 'Plain.' },
        clientConnected: true
      });
      assert.equal('resumedAfterRestart' in plain, false);
    });
  });

  it('a second turn on the same chat extends the transcript', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository);
      await userTurn(repository, { runId: 'chat-run-2', content: 'And the old one?' });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-2',
        summary: { status: 'success', content: 'Revoke it.' },
        clientConnected: true
      });

      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(
        messages.map(entry => entry.role),
        ['user', 'assistant', 'user', 'assistant']
      );
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.messageCount, 4);
      assert.deepEqual(chat.runIds, [RUN_ID, 'chat-run-2'], 'both runs are on the cascade list');
      assert.equal(chat.title, 'How do I rotate the signing key?', 'the first message named it');
    });
  });

  it('leaves an auto-started turn untitled and lets the next message name it', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository, { content: '' });
      assert.equal((await repository.getChat(CHAT_ID)).title, '');

      await assistantTurn(repository);
      await userTurn(repository, { runId: 'chat-run-2', content: 'Now a real question' });
      assert.equal((await repository.getChat(CHAT_ID)).title, 'Now a real question');
    });
  });

  it('never derives a title over one the user chose', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository, { content: '' });
      await repository.renameChat(CHAT_ID, 'Key rotation runbook');

      await userTurn(repository, { runId: 'chat-run-2', content: 'Something else' });
      assert.equal((await repository.getChat(CHAT_ID)).title, 'Key rotation runbook');
    });
  });

  it('stores attachment descriptors, never the upload payload', async () => {
    await withRepository(async ({ repository }) => {
      const message = await userTurn(repository, {
        attachments: [
          { type: 'image/png', name: 'chart.png', size: 2048, data: 'AAAAstillbase64AAAA' },
          { fileType: 'application/pdf', fileName: 'spec.pdf', bytes: 9000 },
          null
        ]
      });

      assert.deepEqual(message.attachments, [
        { type: 'image/png', name: 'chart.png', bytes: 2048 },
        { type: 'application/pdf', name: 'spec.pdf', bytes: 9000 }
      ]);
      const serialized = JSON.stringify(await repository.getMessages(CHAT_ID));
      assert.equal(serialized.includes('AAAAstillbase64AAAA'), false);
    });
  });

  it('stores the byte count and mime type of a document upload', async () => {
    await withRepository(async ({ repository }) => {
      // What the chat client actually sends for a file: `type` is the upload
      // kind and the mime type is on `fileType`, with the size on `fileSize`.
      const message = await userTurn(repository, {
        attachments: [
          {
            type: 'document',
            fileName: 'report.pdf',
            fileSize: 4096,
            fileType: 'application/pdf',
            content: 'extracted text'
          }
        ]
      });

      assert.deepEqual(message.attachments, [
        { type: 'application/pdf', name: 'report.pdf', bytes: 4096 }
      ]);
    });
  });

  it('carries a fork through to the stored history', async () => {
    await withRepository(async ({ repository }) => {
      const first = await userTurn(repository, { content: 'first question' });
      const firstAnswer = await assistantTurn(repository, { content: 'first answer' });
      const second = await userTurn(repository, { runId: 'chat-run-2', content: 'second' });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-2',
        summary: { status: 'success', content: 'second answer' },
        clientConnected: true
      });

      const forked = await userTurn(repository, {
        runId: 'chat-run-3',
        content: 'second, rephrased',
        replaceFromMessageId: second.id
      });

      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(
        messages.map(entry => entry.id),
        [first.id, firstAnswer.id, forked.id]
      );
      assert.equal(
        messages.some(entry => entry.id === second.id),
        false
      );
      assert.deepEqual(
        messages.map(entry => entry.content),
        ['first question', 'first answer', 'second, rephrased']
      );
    });
  });
});

describe('chatMaterializer: a tainted run marks the chat (#3785)', () => {
  it('a tainted run that writes its answer marks the chat; a later unattended run there starts tainted', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository);
      const clean = await repository.getChat(CHAT_ID);
      assert.equal(chatIsTainted(clean), false, 'a clean answer leaves the chat clean');

      await userTurn(repository, { runId: 'chat-run-2' });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-2',
        summary: { status: 'success', content: 'The page says so.', tainted: true },
        clientConnected: false
      });
      const marked = await repository.getChat(CHAT_ID);
      assert.equal(chatIsTainted(marked), true);
      assert.equal(startsTainted({ chat: marked, unattended: true }), true);
      assert.equal(
        startsTainted({ chat: marked, unattended: false }),
        false,
        'a run a person started is governed by its approval mode'
      );

      // A later tainted answer keeps the first time.
      const first = marked.taintedAt;
      await userTurn(repository, { runId: 'chat-run-3' });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-3',
        summary: { status: 'success', content: 'Again.', tainted: true },
        clientConnected: false
      });
      assert.equal((await repository.getChat(CHAT_ID)).taintedAt, first);
    });
  });

  it('a tainted answer marks the chat even when its run no longer holds it', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const held = (await repository.getChat(CHAT_ID)).activeRunId;
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-unclaimed',
        summary: { status: 'success', content: 'The page says so.', tainted: true },
        clientConnected: false
      });
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chatIsTainted(chat), true);
      assert.equal(chat.activeRunId, held, 'the release stays with the run that holds the chat');
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.ok(messages.some(message => message.content === 'The page says so.'));
    });
  });

  it('a tainted run that paused marks the chat: the turn that continues starts untainted', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'paused', content: '', tainted: true },
        clientConnected: true
      });
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chatIsTainted(chat), true);
      // Nothing was written into the transcript.
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(messages.filter(message => message.role === 'assistant').length, 0);
    });
  });

  it('a woken run whose event carries untrusted content starts tainted in any chat', () => {
    assert.equal(startsTainted({ chat: null, envelope: { taint: true }, unattended: true }), true);
    assert.equal(
      startsTainted({ chat: null, envelope: { taint: false }, unattended: true }),
      false
    );
  });
});

describe('chatMaterializer: hasUnseenActivity', () => {
  it('is set when the answer landed with nobody connected', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      // The browser closed while the durable run kept going; the emit result
      // cannot tell you this, so the choke point samples hasChatClient().
      await assistantTurn(repository, {}, false);

      assert.equal((await repository.getChat(CHAT_ID)).hasUnseenActivity, true);
    });
  });

  it('is not set when a client was watching', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, {}, true);

      assert.equal((await repository.getChat(CHAT_ID)).hasUnseenActivity, false);
    });
  });

  it('is set for an aborted run too, and cleared when the chat is opened', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, { status: 'aborted', content: 'half an ans' }, false);
      assert.equal((await repository.getChat(CHAT_ID)).hasUnseenActivity, true);

      await repository.clearUnseen(CHAT_ID);
      assert.equal((await repository.getChat(CHAT_ID)).hasUnseenActivity, false);
    });
  });

  it('a new user turn on an unseen chat clears the mark', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, {}, false);

      await userTurn(repository, { runId: 'chat-run-2', content: 'still here' });
      assert.equal((await repository.getChat(CHAT_ID)).hasUnseenActivity, false);
    });
  });
});

describe('chatMaterializer: a resume after a connect', () => {
  it('claims the chat for the run and stores no user message', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository);
      const runId = 'chat-run-resume';

      const outcome = await settleUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: OWNER,
        identityMode: 'default',
        appId: 'chat',
        modelId: 'gpt-4o',
        settings: { thinkingEnabled: true },
        runId,
        content: '',
        silent: true
      });

      assert.deepEqual(outcome, { message: null, refusal: null, chatStored: true });
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, runId);
      assert.equal(chat.status, 'running');
      assert.equal(chat.settings.thinkingEnabled, true);
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(messages.length, 2, 'only the earlier question and answer');

      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId,
        summary: { status: 'success', content: 'Connected; here is the answer.' },
        clientConnected: true
      });
      const ended = await repository.getChat(CHAT_ID);
      assert.equal(ended.activeRunId ?? null, null, 'the answer released the run');
      assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 3);
    });
  });
});

describe('chatMaterializer: turns that did not go well', () => {
  it('records the abort on the message so a cut-off answer does not read as complete', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, {
        status: 'aborted',
        content: 'Start by ',
        finishReason: 'connection_closed'
      });

      assert.equal(answer.content, 'Start by ', 'the partial answer is kept');
      assert.equal(answer.finishReason, 'connection_closed');
      assert.ok(answer.error, 'an aborted run records an error on the message');
      assert.equal(answer.error.code, 'ABORTED');
      assert.equal(typeof answer.error.message, 'string');

      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.status, 'active', 'an abort is not a broken chat');
      assert.equal(chat.activeRunId, null);

      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(messages.at(-1).error.code, 'ABORTED');
    });
  });

  it('records a failure on the message and marks the chat', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, {
        status: 'error',
        content: '',
        finishReason: 'error',
        errorInfo: { code: 'RATE_LIMIT', message: 'Too many requests' }
      });

      assert.deepEqual(answer.error, { code: 'RATE_LIMIT', message: 'Too many requests' });
      assert.equal(answer.content, '');
      assert.equal((await repository.getChat(CHAT_ID)).status, 'error');
    });
  });

  it('keeps the cause of a failed model call, never the host an admin saw', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, {
        status: 'error',
        content: '',
        finishReason: 'error',
        errorInfo: {
          code: 'NETWORK',
          message: 'Network error',
          failure: {
            failureCause: 'certificateUntrusted',
            upstreamStatus: 502,
            host: 'llm.corp.local',
            errorCode: 'SELF_SIGNED_CERT_IN_CHAIN'
          }
        }
      });

      assert.deepEqual(answer.error, {
        code: 'NETWORK',
        message: 'Network error',
        failureCause: 'certificateUntrusted',
        upstreamStatus: 502
      });
    });
  });

  it('records a failure that arrives on summary.error instead', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, {
        status: 'error',
        content: '',
        error: { code: 'PROVIDER_DOWN', message: 'Upstream unavailable' }
      });

      assert.deepEqual(answer.error, { code: 'PROVIDER_DOWN', message: 'Upstream unavailable' });
    });
  });

  it('records a failure with no detail rather than nothing', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, { status: 'error', content: '' });

      assert.ok(answer.error);
      assert.equal(typeof answer.error.code, 'string');
      assert.equal((await repository.getChat(CHAT_ID)).status, 'error');
    });
  });

  it('writes an empty answer rather than pretending the turn never happened', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, {
        status: 'success',
        content: '',
        finishReason: 'stop'
      });

      assert.equal(answer.content, '');
      assert.equal((await repository.getChat(CHAT_ID)).messageCount, 2);
    });
  });

  it('records nothing for a turn that paused for a clarification', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      // The question is an interaction, not a message; an empty assistant
      // bubble in the transcript would be a visible defect.
      const answer = await assistantTurn(repository, { status: 'paused', content: '' });

      assert.equal(answer, null);
      assert.equal((await repository.getChat(CHAT_ID)).messageCount, 1);
    });
  });

  it('drops usage that carries no counters', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const answer = await assistantTurn(repository, {
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
      });

      assert.equal('usage' in answer, false);
    });
  });

  it('stores the context with its system prompt share, for the next turn to start from', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const context = {
        contextWindow: 128000,
        inputTokens: 5400,
        maxOutputTokens: 4096,
        source: 'provider',
        systemTokens: 1200,
        unknown: 'dropped'
      };
      const answer = await assistantTurn(repository, { context });
      const { unknown: _dropped, ...expected } = context;
      assert.deepEqual(answer.context, expected);
      const without = { ...context, systemTokens: undefined };
      await userTurn(repository);
      const older = await assistantTurn(repository, { context: without });
      assert.equal('systemTokens' in older.context, false);
    });
  });
});

describe('chatMaterializer: a turn that was superseded', () => {
  /**
   * The interleaving `ChatService.runTurn` produces when a second turn starts
   * on a chat that is still generating: it aborts the first turn's controller
   * and writes its own user message immediately, while the aborted turn is
   * still unwinding towards its assistant half.
   *
   * @param {ChatRepository} repository - Repository under test.
   * @returns {Promise<void>}
   */
  async function supersede(repository) {
    await userTurn(repository, { content: 'first question' });
    await userTurn(repository, { runId: 'chat-run-2', content: 'second question' });
    await assistantTurn(repository, { status: 'aborted', content: 'half an ans' }, false);
  }

  it('does not announce the chat idle while its replacement is still running', async () => {
    await withRepository(async ({ repository }) => {
      await supersede(repository);

      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, 'chat-run-2', 'the live run still owns the chat');
      assert.equal(chat.status, 'running');
      assert.equal(chat.hasUnseenActivity, false, 'the live turn decides this, not the dead one');
    });
  });

  it('keeps the partial answer next to the question it answers', async () => {
    await withRepository(async ({ repository }) => {
      await supersede(repository);

      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(
        messages.map(entry => entry.content),
        ['first question', 'half an ans', 'second question'],
        'appending would replay [user, user, assistant] to the model on every later turn'
      );
      assert.deepEqual(
        messages.map(entry => entry.runId),
        [RUN_ID, RUN_ID, 'chat-run-2']
      );
      assert.equal(messages[1].error.code, 'ABORTED');
    });
  });

  it('the replacement still releases the chat when it finishes', async () => {
    await withRepository(async ({ repository }) => {
      await supersede(repository);
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-2',
        summary: { status: 'success', content: 'the real answer' },
        clientConnected: true
      });

      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, null);
      assert.equal(chat.status, 'active');
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(
        messages.map(entry => entry.content),
        ['first question', 'half an ans', 'second question', 'the real answer']
      );
    });
  });
});

describe('chatMaterializer: nothing to write to', () => {
  it('writes nothing without a repository', async () => {
    assert.equal(await materializeUserTurn({ repository: null, chatId: CHAT_ID }), null);
    assert.equal(await materializeAssistantTurn({ repository: null, chatId: CHAT_ID }), null);
  });

  it('writes nothing when storage is unavailable', async () => {
    const repository = new ChatRepository({ logger: quietLogger() });

    assert.equal(await userTurn(repository), null);
    assert.equal(await assistantTurn(repository), null);
  });

  it('does not orphan an answer whose chat document is gone', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await repository.deleteChat(CHAT_ID);

      assert.equal(await assistantTurn(repository), null);
      assert.deepEqual(await repository.getMessages(CHAT_ID), { version: 1, messages: [] });
    });
  });

  it('a storage failure never fails the turn', async () => {
    await withRepository(async ({ repository }) => {
      // The seam the materializer talks to is the repository, so that is where
      // the fault goes in; everything below it stays real.
      const broken = Object.create(repository);
      broken.appendMessage = async () => {
        throw new Error('disk is on fire');
      };

      assert.equal(await userTurn(broken), null, 'the user turn resolves instead of rejecting');
      assert.equal(await assistantTurn(broken), null);
      // The chat itself was created before the append failed; the turn that
      // wrapped this call is unaffected either way.
      assert.ok(await repository.getChat(CHAT_ID));
    });
  });

  it('releases the run even when the answer cannot be stored', async () => {
    // The append and the release used to share one try, so a rejecting
    // `appendMessage` skipped `releaseRun` and left the chat claiming a run
    // that had ended. Nothing else clears `activeRunId` — there is no
    // equivalent of the workflow orphan sweeper — so the chat stayed
    // `running` until the user sent another turn, and every open in between
    // replayed a dead run and spun on an empty placeholder.
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      assert.equal((await repository.getChat(CHAT_ID)).status, 'running');

      const broken = Object.create(repository);
      broken.appendMessage = async () => {
        throw new Error('lock lease expired mid-write');
      };

      await assistantTurn(broken);

      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, null, 'the run is released');
      assert.notEqual(chat.status, 'running', 'and the chat is not left claiming it');
    });
  });

  it('a failure creating the chat is swallowed too', async () => {
    await withRepository(async ({ repository }) => {
      const broken = Object.create(repository);
      broken.ensureChat = async () => {
        throw new Error('lock service unreachable');
      };

      assert.equal(await userTurn(broken), null);
      assert.equal(await repository.getChat(CHAT_ID), null);
    });
  });
});

describe('chatMaterializer: the order the two writes become visible', () => {
  it('stores the answer before the chat is announced idle with unseen activity', async () => {
    // "Idle, and there is something new to read" (activeRunId: null +
    // hasUnseenActivity) must never be visible before the answer is stored:
    // opening the chat there clears the unseen flag and returns a transcript
    // without the answer, and the flag never comes back. The release now rides
    // in the append's own chat write, which follows the transcript write.
    await withRepository(async ({ repository, provider }) => {
      await userTurn(repository);

      const seen = [];
      const spy = Object.create(repository);
      spy.appendMessage = async (...args) => {
        seen.push('append');
        return repository.appendMessage(...args);
      };
      spy.releaseRun = async (...args) => {
        seen.push('release');
        return repository.releaseRun(...args);
      };
      const realPut = provider.documents.put.bind(provider.documents);
      const puts = [];
      provider.documents.put = async (ns, key, data, opts) => {
        if (ns === CHATS_NAMESPACE && data.activeRunId === null) {
          const messages = await repository.getMessages(CHAT_ID);
          puts.push(
            messages.messages.some(m => m.role === 'assistant')
              ? 'idle-after-answer'
              : 'idle-before-answer'
          );
        }
        return realPut(ns, key, data, opts);
      };

      const outcome = await settleAssistantTurn({
        repository: spy,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'Run the rotate script.' },
        clientConnected: false
      });

      assert.deepEqual(seen, ['append'], 'released with the answer, no second lock');
      assert.deepEqual(puts, ['idle-after-answer']);
      assert.equal(outcome.released, true);

      // And the settled document agrees with the transcript it points at.
      const chat = await repository.getChat(CHAT_ID);
      const messages = await repository.getMessages(CHAT_ID);
      assert.equal(chat.activeRunId, null);
      assert.equal(chat.hasUnseenActivity, true);
      assert.equal(chat.messageCount, messages.messages.length);
      assert.equal(messages.messages.at(-1).role, 'assistant');
    });
  });

  it('still releases the run when a paused turn stores no answer', async () => {
    // The early return for a clarification pause must not leave the chat
    // looking like it is still running.
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const message = await assistantTurn(repository, { status: 'paused', content: '' });

      assert.equal(message, null);
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, null);
    });
  });
});

describe('chatMaterializer: one chat lock per half of a turn', () => {
  /** Count named locks and document puts on the provider while `fn` runs. */
  async function counting(provider, fn) {
    const counts = { locks: [], puts: [] };
    const realLock = provider.locks.withLock.bind(provider.locks);
    const realPut = provider.documents.put.bind(provider.documents);
    provider.locks.withLock = (name, ...rest) => {
      counts.locks.push(name.split(':')[0]);
      return realLock(name, ...rest);
    };
    provider.documents.put = (ns, ...rest) => {
      counts.puts.push(ns);
      return realPut(ns, ...rest);
    };
    try {
      await fn();
    } finally {
      provider.locks.withLock = realLock;
      provider.documents.put = realPut;
    }
    return counts;
  }

  it('takes the chat lock twice and writes the chat twice for a follow-up turn', async () => {
    await withRepository(async ({ repository, provider }) => {
      await userTurn(repository);
      await assistantTurn(repository);
      const next = { runId: 'chat-run-2' };
      const counts = await counting(provider, async () => {
        await userTurn(repository, { ...next, content: 'And the backup key?' });
        await materializeAssistantTurn({
          repository,
          chatId: CHAT_ID,
          runId: next.runId,
          summary: { status: 'success', content: 'Same script.' },
          clientConnected: true
        });
      });
      assert.deepEqual(counts.locks, ['chat', 'chat']);
      assert.deepEqual(
        counts.puts.filter(ns => ns === CHATS_NAMESPACE).length,
        2,
        'one chat write per half'
      );
      assert.equal(counts.puts.filter(ns => ns !== CHATS_NAMESPACE).length, 2, 'two transcripts');
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, null);
      assert.equal(chat.status, 'active');
      assert.equal(chat.messageCount, 4);
      assert.deepEqual(chat.runIds, [RUN_ID, next.runId]);
    });
  });

  it('marks the chat running even when the question cannot be appended', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository);
      const failing = Object.create(repository);
      failing.appendMessage = async () => {
        throw new Error('disk full');
      };
      assert.equal(await userTurn(failing, { runId: 'chat-run-2' }), null);
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, 'chat-run-2');
      assert.equal(chat.status, 'running');
    });
  });

  it('releases the run when the answer cannot be appended', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const failing = Object.create(repository);
      failing.appendMessage = async () => {
        throw new Error('disk full');
      };
      const outcome = await settleAssistantTurn({
        repository: failing,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'lost' },
        clientConnected: true
      });
      assert.equal(outcome.released, true);
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, null);
      assert.equal(chat.status, 'active');
    });
  });

  it('releases the run when the answer is skipped because the run was answered', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository);
      // Somebody claims the chat for the same run again, then a second writer
      // settles it with onlyIfUnanswered: nothing is appended, the run is
      // still released.
      await repository.updateChat(CHAT_ID, { activeRunId: RUN_ID, status: 'running' });
      const outcome = await settleAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'again' },
        clientConnected: true,
        onlyIfUnanswered: true
      });
      assert.equal(outcome.skipped, true);
      assert.equal(outcome.released, true);
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, null);
      assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 2);
    });
  });

  it('stores a superseded answer without releasing the run that replaced it', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await userTurn(repository, { runId: 'chat-run-2', content: 'Never mind, other question' });
      const outcome = await settleAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'late answer' },
        clientConnected: true
      });
      assert.ok(outcome.message);
      assert.equal(outcome.released, false);
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, 'chat-run-2');
      assert.equal(chat.status, 'running');
    });
  });
});

describe('chatMaterializer: MCP App views', () => {
  const view = {
    callId: 'call_1',
    toolId: 'drawio__create_diagram',
    serverId: 'drawio',
    toolName: 'create_diagram',
    resourceUri: 'ui://drawio/mcp-app.html',
    args: { mermaid: 'flowchart LR; A-->B' },
    toolResult: { content: [{ type: 'text', text: 'drawn' }], structuredContent: { xml: '<x/>' } }
  };

  it('stores the views a turn rendered with the answer, so reopening the chat redraws them', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, { mcpApps: [view] });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(messages.at(-1).mcpApps, [view]);
    });
  });

  it('a turn without views stores no field at all', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, { mcpApps: [] });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal('mcpApps' in messages.at(-1), false);
    });
  });

  it('views beyond the storage budget keep their reference but drop their payload', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const big = { ...view, callId: 'call_2', args: { mermaid: 'x'.repeat(2.5 * 1024 * 1024) } };
      await assistantTurn(repository, { mcpApps: [view, big] });
      const { messages } = await repository.getMessages(CHAT_ID);
      const [first, second] = messages.at(-1).mcpApps;
      assert.deepEqual(first, view);
      assert.equal(second.callId, 'call_2');
      assert.equal(second.payloadOmitted, true);
      assert.equal(second.args, undefined);
    });
  });
});

describe('chatMaterializer: sources behind the answer', () => {
  const langdock = {
    id: 'url:langdock.com',
    provider: 'web',
    kind: 'page',
    url: 'https://langdock.com/',
    title: 'Langdock',
    snippet: 'AI platform',
    read: { ok: true },
    private: false
  };
  const contract = {
    id: 'ifinder:sp-7f3a9c11',
    provider: 'ifinder',
    kind: 'document',
    title: 'Supplier contract ACME',
    url: 'https://sp.example/acme.pdf',
    ref: { id: 'sp-7f3a9c11', scope: 'sales' },
    passages: [{ text: 'Notice period: three months.', marker: 's:1' }],
    markers: ['r:1'],
    private: true
  };

  it('stores sources and queries, so a reopened chat shows the same panel and citations', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, {
        content: 'Langdock is an AI platform [1](https://langdock.com/).',
        sources: {
          items: [langdock, contract, { ...contract, injected: 'dropped' }],
          queries: ['what is langdock'],
          supports: []
        }
      });
      const { messages } = await repository.getMessages(CHAT_ID);
      const stored = messages.at(-1);
      assert.equal(stored.content, 'Langdock is an AI platform [1](https://langdock.com/).');
      assert.deepEqual(stored.sources, {
        items: [langdock, contract],
        queries: ['what is langdock']
      });
      assert.equal('citations' in stored, false);
      assert.equal('webSearch' in stored, false);
    });
  });

  it('writes Google grounding supports into the stored text as citation markers', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, {
        content: 'Langdock is an AI platform. It was founded in 2023.',
        sources: {
          items: [
            {
              id: 'url:vertexaisearch.cloud.google.com/r/1',
              provider: 'web',
              kind: 'page',
              url: 'https://vertexaisearch.cloud.google.com/r/1',
              site: 'langdock.com',
              cited: true,
              private: false
            }
          ],
          queries: ['langdock'],
          supports: [
            {
              text: 'It was founded in 2023.',
              urls: ['https://vertexaisearch.cloud.google.com/r/1']
            }
          ]
        }
      });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(
        messages.at(-1).content,
        'Langdock is an AI platform. It was founded in 2023.[1](https://vertexaisearch.cloud.google.com/r/1)'
      );
      assert.equal('supports' in messages.at(-1).sources, false);
    });
  });

  it('a turn that found nothing stores no field', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      await assistantTurn(repository, { sources: { items: [], queries: [], supports: [] } });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal('sources' in messages.at(-1), false);
    });
  });
});

describe('chatMaterializer: projects written under the chat lock', () => {
  const projects = (fields = {}) => ({ attach: [], maxAttached: 10, ...fields });
  const turn = (repository, runId, fields) =>
    settleUserTurn({
      repository,
      chatId: CHAT_ID,
      ownerId: OWNER,
      identityMode: 'default',
      appId: 'chat',
      runId,
      content: `question of ${runId}`,
      projects: projects(fields)
    });

  it('lets only one of two overlapping first turns open the chat in its project', async () => {
    await withRepository(async ({ repository }) => {
      // Both turns read the chat before either was stored: no container, no
      // messages. Each claims a different project.
      const [a, b] = await Promise.all([
        turn(repository, 'chat-run-a', { claimContainer: 'prj_a' }),
        turn(repository, 'chat-run-b', { claimContainer: 'prj_b' })
      ]);
      const won = [a, b].filter(result => result.message);
      const refused = [a, b].filter(result => result.refusal);
      assert.equal(won.length, 1, 'one turn is stored');
      assert.equal(refused.length, 1, 'the other is refused');
      assert.equal(refused[0].refusal.code, 'PROJECT_MISMATCH');
      assert.equal(refused[0].message, null);
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.projectId, won[0] === a ? 'prj_a' : 'prj_b');
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(messages.length, 1, 'nothing of the refused turn is stored');
      assert.equal(chat.activeRunId, messages[0].runId, 'the refused turn never claimed the chat');
    });
  });

  it('refuses a container claim on a chat that has messages by then, and an asserted container that changed', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository);
      const late = await turn(repository, 'chat-run-late', { claimContainer: 'prj_a' });
      assert.equal(late.refusal?.code, 'PROJECT_MISMATCH');
      assert.equal((await repository.getChat(CHAT_ID)).projectId ?? null, null);
      // An explicit "no project" that still holds is no conflict.
      const plain = await turn(repository, 'chat-run-plain', { expectedContainer: null });
      assert.ok(plain.message);
      await repository.updateChat(CHAT_ID, { projectId: 'prj_moved' });
      const stale = await turn(repository, 'chat-run-stale', { expectedContainer: null });
      assert.equal(stale.refusal?.code, 'PROJECT_MISMATCH');
    });
  });

  it('refuses a projectless question when a racing first turn claimed a project before it was appended', async () => {
    for (const projectless of [{ expectedContainer: null }, null]) {
      await withRepository(async ({ repository }) => {
        // Turn A asked outside a project; it pauses after its chat patch,
        // right before its question is appended.
        let release;
        const gate = new Promise(resolve => {
          release = resolve;
        });
        let paused;
        const atAppend = new Promise(resolve => {
          paused = resolve;
        });
        const pausing = new Proxy(repository, {
          get(target, key) {
            const value = target[key];
            if (key !== 'appendMessage')
              return typeof value === 'function' ? value.bind(target) : value;
            return async (chatId, message, options) => {
              if (message.runId === 'chat-run-a') {
                paused();
                await gate;
              }
              return target.appendMessage(chatId, message, options);
            };
          }
        });
        const a = settleUserTurn({
          repository: pausing,
          chatId: CHAT_ID,
          ownerId: OWNER,
          identityMode: 'default',
          appId: 'chat',
          runId: 'chat-run-a',
          content: 'a private question',
          ...(projectless ? { projects: projects(projectless) } : {}),
          projectId: null
        });
        await atAppend;
        // Turn B opens the chat in a shared project meanwhile: no messages yet.
        const b = await turn(repository, 'chat-run-b', { claimContainer: 'prj_shared' });
        assert.ok(b.message, 'the claim holds while the chat has no messages');
        release();
        const refused = await a;
        assert.equal(refused.refusal?.code, 'PROJECT_MISMATCH');
        assert.equal(refused.message, null);
        const { messages } = await repository.getMessages(CHAT_ID);
        assert.deepEqual(
          messages.map(entry => entry.content),
          ['question of chat-run-b'],
          'the projectless question never lands in the project chat'
        );
        const chat = await repository.getChat(CHAT_ID);
        assert.equal(chat.projectId, 'prj_shared');
        assert.equal(chat.activeRunId, 'chat-run-b', 'the accepted turn keeps the chat');
      });
    }
  });

  it('keeps the attachments of two overlapping turns, within the cap', async () => {
    await withRepository(async ({ repository }) => {
      await userTurn(repository, { projects: projects({ attach: ['prj_a'] }) });
      // Both tabs read `[prj_a]` and attach one project each.
      const [b, c] = await Promise.all([
        turn(repository, 'chat-run-b', { attach: ['prj_b'] }),
        turn(repository, 'chat-run-c', { attach: ['prj_c'] })
      ]);
      assert.ok(b.message && c.message);
      const attached = (await repository.getChat(CHAT_ID)).attachedProjectIds;
      assert.equal(attached[0], 'prj_a');
      assert.deepEqual([...attached].sort(), ['prj_a', 'prj_b', 'prj_c']);

      // The union is capped, however many turns add to it.
      const many = Array.from({ length: 12 }, (_, index) => `prj_m${index}`);
      await Promise.all([
        turn(repository, 'chat-run-m1', { attach: many.slice(0, 6) }),
        turn(repository, 'chat-run-m2', { attach: many.slice(6) })
      ]);
      const capped = (await repository.getChat(CHAT_ID)).attachedProjectIds;
      assert.equal(capped.length, 10);
      assert.deepEqual(capped.slice(0, 3), attached, 'the stored ones are kept first');
    });
  });
});

describe('boundStoredAuthPrompts', () => {
  it('keeps well-formed cards, one per integration, scopes only when some remain', () => {
    assert.deepEqual(
      boundStoredAuthPrompts([
        null,
        { name: 'no integration' },
        { integration: 'okta', reason: 'insufficient_scope', scopes: ['', 7, 'tickets:write'] },
        { integration: 'okta', reason: 'expired' },
        { integration: 'jira', scopes: ['', null] }
      ]),
      [
        {
          integration: 'okta',
          name: 'okta',
          reason: 'insufficient_scope',
          scopes: ['tickets:write']
        },
        { integration: 'jira', name: 'jira', reason: 'not_connected' }
      ]
    );
    assert.deepEqual(boundStoredAuthPrompts('nope'), []);
  });

  it('keeps at most ten', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ integration: `i${i}` }));
    assert.equal(boundStoredAuthPrompts(many).length, 10);
  });
});

describe('chatMaterializer: the evidence record', () => {
  /** A journal with one model call. */
  const journal = {
    readEvents: async () => [
      { seq: 1, ts: 't1', type: RUN_LOG_EVENTS.RUN_START, data: { kind: 'chat' } },
      {
        seq: 2,
        ts: 't2',
        type: RUN_LOG_EVENTS.REQUEST_HEADER,
        data: {
          step: 0,
          requestId: 'req-1',
          model: 'gpt-4o',
          provider: 'openai',
          messagesHash: 'h',
          messageCount: 1,
          reason: 'initial',
          messages: [{ role: 'user', content: 'How do I rotate the signing key?' }],
          toolSchemasHash: null,
          callConfig: {}
        }
      }
    ]
  };

  /** Run `fn` with a repository whose evidence store is on the same provider. */
  async function withEvidence(fn) {
    await withRepository(async ({ provider }) => {
      const evidence = new ChatEvidenceRepository({
        documents: provider.documents,
        blobs: provider.blobs,
        locks: provider.locks
      });
      const repository = new ChatRepository({
        documents: provider.documents,
        locks: provider.locks,
        logger: quietLogger(),
        evidence
      });
      try {
        await fn({ repository, evidence, provider });
      } finally {
        await evidenceWritesSettled();
      }
    });
  }

  async function answer(repository, runLog = journal, chatId = CHAT_ID) {
    const stored = await materializeAssistantTurn({
      repository,
      chatId,
      runId: RUN_ID,
      summary: { status: 'success', content: 'Run the rotate script.' },
      clientConnected: true,
      runLog
    });
    await evidenceWritesSettled();
    return stored;
  }

  async function stored(provider) {
    const docs = await provider.documents.list('chat-evidence', { limit: 100 });
    const blobs = await provider.blobs.list('chat-evidence-content', { limit: 100 });
    return { docs: docs.items.length, blobs: blobs.items.length };
  }

  it('stores the record after the answer, keyed by its message id; the answer names nothing', async () => {
    await withEvidence(async ({ repository, evidence }) => {
      await userTurn(repository);
      const message = await answer(repository);
      assert.equal('evidence' in message, false, 'no pointer on the message');
      const doc = await evidence.getRecord('chat', CHAT_ID, message.id);
      assert.equal(doc.ownerId, OWNER);
      assert.equal(doc.data.messageId, message.id);
      assert.equal(doc.data.calls.length, 1);
    });
  });

  it('stores no record while the switch is off', async () => {
    const original = configCache.getPlatform;
    configCache.getPlatform = () => ({ chats: { evidence: { enabled: false } } });
    try {
      await withEvidence(async ({ repository, evidence }) => {
        await userTurn(repository);
        const message = await answer(repository);
        assert.equal(await evidence.getRecord('chat', CHAT_ID, message.id), null);
      });
    } finally {
      configCache.getPlatform = original;
    }
  });

  it('stores the answer without a record when building it fails', async () => {
    await withEvidence(async ({ repository, evidence }) => {
      await userTurn(repository);
      const broken = {
        readEvents: async () => {
          throw new Error('journal unreadable');
        }
      };
      const message = await answer(repository, broken);
      assert.equal(message.content, 'Run the rotate script.');
      assert.equal(await evidence.getRecord('chat', CHAT_ID, message.id), null);
      assert.equal((await repository.getChat(CHAT_ID)).activeRunId, null);
    });
  });

  it('leaves nothing behind when the chat is gone', async () => {
    await withEvidence(async ({ repository, provider }) => {
      const message = await answer(repository, journal, 'chat-gone');
      assert.equal(message, null);
      assert.deepEqual(await stored(provider), { docs: 0, blobs: 0 });
    });
  });

  it("keeps no evidence for a guest's chat", async () => {
    await withEvidence(async ({ repository, provider }) => {
      await userTurn(repository, { ownerId: 'guest-abc' });
      await answer(repository);
      assert.deepEqual(await stored(provider), { docs: 0, blobs: 0 });
    });
  });

  it('an edit removes the dropped answer record and its own content; a chat delete removes all', async () => {
    await withEvidence(async ({ repository, evidence, provider }) => {
      await userTurn(repository);
      const first = await answer(repository);
      await repository.claimRun(CHAT_ID, 'chat-run-2', { isBusy: () => false });
      const question = await repository.appendMessage(CHAT_ID, {
        role: 'user',
        content: 'And then?',
        runId: 'chat-run-2'
      });
      const secondJournal = {
        readEvents: async () => [
          ...(await journal.readEvents()),
          {
            seq: 3,
            ts: 't3',
            type: RUN_LOG_EVENTS.REQUEST_HEADER,
            data: {
              step: 1,
              requestId: 'req-2',
              reason: 'append',
              messageCount: 2,
              messagesDelta: [{ role: 'user', content: 'And then?' }],
              toolSchemasHash: null,
              callConfig: {}
            }
          }
        ]
      };
      const second = await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: 'chat-run-2',
        summary: { status: 'success', content: 'Then restart.' },
        clientConnected: true,
        runLog: secondJournal
      });
      await evidenceWritesSettled();
      const both = (await stored(provider)).blobs;
      // The second record points the history into the first answer's pack and
      // stores only what it added.
      const secondRecord = (await evidence.getRecord('chat', CHAT_ID, second.id)).data;
      const firstQuestion = secondRecord.calls[0].messages.append[0].message.slice(7);
      const added = secondRecord.calls[1].messages.append[0].message.slice(7);
      assert.equal(secondRecord.content[firstQuestion], first.id);
      assert.equal(secondRecord.content[added], second.id);
      assert.equal(both, 2, 'one pack per answer');

      // Resend from the second question: its answer goes, the first stays,
      // and so does the content the first still names.
      await repository.appendMessage(
        CHAT_ID,
        { role: 'user', content: 'Edited', runId: 'chat-run-3' },
        { replaceFromMessageId: question.message.id }
      );
      await evidenceWritesSettled();
      assert.equal(await evidence.getRecord('chat', CHAT_ID, second.id), null);
      assert.ok(await evidence.getRecord('chat', CHAT_ID, first.id));
      const left = (await stored(provider)).blobs;
      assert.ok(
        left > 0 && left < both,
        `only the second answer's own content goes (${both} → ${left})`
      );

      await repository.deleteMessage(CHAT_ID, first.id);
      await evidenceWritesSettled();
      assert.deepEqual(await stored(provider), { docs: 0, blobs: 0 }, 'swept with the last record');

      await answer(repository);
      await repository.deleteChat(CHAT_ID);
      assert.deepEqual(await stored(provider), { docs: 0, blobs: 0 }, 'the chat takes all of it');
    });
  });

  it('writes no record for an answer that left the transcript before the write', async () => {
    await withEvidence(async ({ repository, provider }) => {
      await userTurn(repository);
      const ref = await recordChatEvidence({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        messageId: 'gone-already',
        summary: { status: 'success', content: 'x' },
        runLog: journal
      });
      assert.equal(ref, null);
      assert.deepEqual(await stored(provider), { docs: 0, blobs: 0 });
    });
  });

  it('a message delete removes the record even when the artifact cleanup after it fails', async () => {
    await withEvidence(async ({ repository, evidence, provider }) => {
      await userTurn(repository);
      const message = await answer(repository);
      // The answer names an artifact whose cleanup throws.
      const transcript = await provider.documents.get('chat-messages', CHAT_ID);
      transcript.data.messages[1].artifacts = [{ id: 'art-1', kind: 'image' }];
      await provider.documents.put('chat-messages', CHAT_ID, transcript.data);
      repository.artifactStore = () => ({
        deleteMany: async () => {
          throw new Error('artifact store down');
        }
      });
      await assert.rejects(repository.deleteMessage(CHAT_ID, message.id), /artifact store down/);
      await evidenceWritesSettled();
      assert.equal(await evidence.getRecord('chat', CHAT_ID, message.id), null);
    });
  });

  it('keeps no record for an answer another writer already stored', async () => {
    await withEvidence(async ({ repository, provider }) => {
      await userTurn(repository);
      await answer(repository);
      await repository.claimRun(CHAT_ID, RUN_ID, { isBusy: () => false });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'Second writer' },
        clientConnected: true,
        onlyIfUnanswered: true,
        runLog: journal
      });
      await evidenceWritesSettled();
      assert.equal((await stored(provider)).docs, 1, 'only the stored answer keeps a record');
    });
  });
});

describe('chatMaterializer: whether the turn has a chat to store into', () => {
  const turn = repository =>
    settleUserTurn({
      repository,
      chatId: CHAT_ID,
      ownerId: OWNER,
      identityMode: 'default',
      appId: 'chat',
      modelId: 'gpt-4o',
      runId: 'chat-run-stored',
      content: 'hello'
    });

  it('says so when the chat is stored', async () => {
    await withRepository(async ({ repository }) => {
      const outcome = await turn(repository);
      assert.equal(outcome.chatStored, true);
      assert.ok(outcome.message?.id);
    });
  });

  it('says not when the chat could not be created, so no file is stored under it', async () => {
    const unavailable = await turn({ ensureChat: async () => null });
    assert.equal(unavailable.chatStored, false);
    const failing = await turn({
      ensureChat: async () => {
        throw new Error('disk full');
      }
    });
    assert.equal(failing.chatStored, false);
    assert.equal((await settleUserTurn({ repository: null })).chatStored, false);
  });

  it('refuses an edit that could not be stored, so the model does not answer the old branch', async () => {
    await withRepository(async ({ repository }) => {
      const first = await turn(repository);
      const failing = Object.create(repository);
      failing.appendMessage = async () => {
        throw new Error('checkpoint store down');
      };
      const outcome = await settleUserTurn({
        repository: failing,
        chatId: CHAT_ID,
        ownerId: OWNER,
        identityMode: 'default',
        appId: 'chat',
        modelId: 'gpt-4o',
        runId: 'chat-run-edit',
        content: 'hello, but different',
        replaceFromMessageId: first.message.id
      });
      assert.equal(outcome.message, null);
      assert.equal(outcome.refusal?.code, 'CHAT_STORAGE_UNAVAILABLE');
    });
  });

  it('runs an edit whose transcript was written before the failure, without refusing it', async () => {
    await withRepository(async ({ repository }) => {
      const first = await turn(repository);
      const failing = Object.create(repository);
      failing.appendMessage = async () => {
        const error = new Error('chat document not written');
        error.transcriptCommitted = true;
        error.committedMessage = { id: 'm-edit', role: 'user', content: 'hello, but different' };
        throw error;
      };
      const outcome = await settleUserTurn({
        repository: failing,
        chatId: CHAT_ID,
        ownerId: OWNER,
        identityMode: 'default',
        appId: 'chat',
        modelId: 'gpt-4o',
        runId: 'chat-run-edit-committed',
        content: 'hello, but different',
        replaceFromMessageId: first.message.id
      });
      assert.equal(outcome.refusal, null);
      assert.equal(outcome.message?.id, 'm-edit', 'the stored message, which a stored job needs');
    });
  });
});
