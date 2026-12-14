// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A scheduled run continued after a restart stores its question only when the
 * attempt before did not get that far (`taskExecution.js`, `chatHoldsQuestion`).
 * The run is marked running with its ledger run before the turn is prepared:
 * a process that died in that window left no question, and the continued run
 * (which then runs from its start) stores it, once.
 *
 * Run: node --test server/tests/scheduled-tasks-resume-question.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as tasks from '../services/scheduler/tasks/taskService.js';
import { chatHoldsQuestion, executeTaskRun } from '../services/scheduler/tasks/taskExecution.js';
import { getScheduledTaskRepository } from '../services/scheduler/tasks/ScheduledTaskRepository.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { newRunId } from '../services/loop/RunLog.js';
import {
  cleanup,
  principal,
  scriptedChatService,
  setupHarness,
  taskInput,
  teardownHarness
} from './helpers/scheduledTaskHarness.js';
import { openaiText } from './loop/helpers/llmFixtures.js';

before(() => setupHarness());
after(() => teardownHarness());

const ada = () => principal({ id: 'user-ada', name: 'Ada' });

describe('a scheduled run continued after a restart', () => {
  it('stores its question when the process died before the question was stored', async () => {
    const user = ada();
    const task = await tasks.createTask(user, taskInput());
    const queued = await tasks.requestRun(user, task.id);
    // The attempt before marked the run running with its ledger run, and died
    // before its turn stored anything.
    const ledgerRunId = newRunId('chat');
    await getScheduledTaskRepository().mutateRun(task.id, queued.id, stored => ({
      ...stored,
      status: 'running',
      activeLedgerRunId: ledgerRunId
    }));
    const { deps } = scriptedChatService([openaiText(['Done.'])]);
    const run = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { ...deps, resume: { attempt: 2, reason: 'pickup' } }
    );
    assert.equal(run.status, 'succeeded', JSON.stringify(run.reason));
    const { messages } = await getChatRepository().getMessages(run.chatId);
    const questions = messages.filter(message => message.role === 'user');
    assert.equal(questions.length, 1, 'the question, once');
    assert.equal(questions[0].runId, ledgerRunId);
    assert.equal(messages.filter(message => message.role === 'assistant').length, 1);
    await cleanup(user);
  });

  it('chatHoldsQuestion reads the chat for a user message of the ledger run', async () => {
    const repository = {
      getMessages: async chatId =>
        chatId === 'c1'
          ? {
              messages: [
                { role: 'user', runId: 'chat-a' },
                { role: 'assistant', runId: 'chat-b' }
              ]
            }
          : Promise.reject(new Error('unreadable'))
    };
    assert.equal(await chatHoldsQuestion('c1', 'chat-a', repository), true);
    assert.equal(await chatHoldsQuestion('c1', 'chat-b', repository), false, 'an answer only');
    assert.equal(await chatHoldsQuestion('c2', 'chat-a', repository), false, 'unreadable');
    assert.equal(await chatHoldsQuestion(undefined, 'chat-a', repository), false, 'no chat yet');
  });
});
