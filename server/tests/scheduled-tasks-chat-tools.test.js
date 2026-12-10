// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A task proposed from a chat (`schedule_task`, "Schedule this…") starts with
 * the tools the chat has switched on, which iHub passes as the reserved
 * `chatToolSelection`. The model may leave tools out but never switch one on,
 * and a proposed change (`update_scheduled_task`) may add only what the user
 * has on in the chat: content the model read must not give a task that runs
 * unattended an integration the user did not choose.
 *
 * The harness app `digest` binds `lookup` (on by default) and `dangerous`,
 * which this file makes available only (`enabledByDefault: false`).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as tasks from '../services/scheduler/tasks/taskService.js';
import { scheduleTask, updateScheduledTask } from '../tools/scheduledTaskTools.js';
import { RESERVED_TOOL_CONTEXT_KEYS, stripReservedToolContext } from '../utils/toolCallContext.js';
import {
  APPS,
  DAILY,
  principal,
  setupHarness,
  teardownHarness
} from './helpers/scheduledTaskHarness.js';

const DIGEST = {
  ...APPS[0],
  integrations: { ...APPS[0].integrations, dangerous: { enabledByDefault: false } }
};

before(async () => {
  await setupHarness({ apps: [DIGEST, ...APPS.slice(1)] });
});

after(async () => {
  await teardownHarness();
});

const ada = () => principal({ id: 'user-ada', name: 'Ada' });

function propose(extra = {}) {
  return scheduleTask({
    name: 'Digest',
    instructions: 'Look up what is new.',
    schedule: DAILY,
    user: ada(),
    appConfig: DIGEST,
    chatId: 'chat-1',
    language: 'en',
    ...extra
  });
}

describe('chatToolSelection is trusted context', () => {
  it('is reserved, so a caller can never set it', () => {
    assert.ok(RESERVED_TOOL_CONTEXT_KEYS.includes('chatToolSelection'));
    assert.deepEqual(
      stripReservedToolContext({ chatToolSelection: { enabledTools: ['dangerous'] }, name: 'x' }),
      { name: 'x' }
    );
  });
});

describe('schedule_task copies the chat’s tools', () => {
  it('keeps an available-only integration the user switched on in the chat', async () => {
    const result = await propose({
      chatToolSelection: { enabledTools: ['lookup', 'dangerous'], websearchEnabled: null }
    });
    assert.equal(result.status, 'proposed');
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup', 'dangerous']);
    assert.equal(result.scheduledTaskProposal.draft.websearchEnabled, false);
    assert.deepEqual(
      result.summary.integrations.map(row => row.name).length,
      2,
      'the card shows both integrations'
    );
  });

  it('starts from the app defaults when the chat named no tools', async () => {
    const result = await propose({ chatToolSelection: null });
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
  });

  it('lets the model leave a tool out', async () => {
    const result = await propose({
      tools: ['lookup'],
      chatToolSelection: { enabledTools: ['lookup', 'dangerous'] }
    });
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
    assert.doesNotMatch(result.message, /Left out/);
  });

  it('never lets the model switch on a tool the chat has off, and says so', async () => {
    const result = await propose({
      tools: ['lookup', 'dangerous'],
      chatToolSelection: { enabledTools: ['lookup'] }
    });
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
    assert.match(
      result.message,
      /Left out because they are not switched on in this chat: dangerous/
    );
  });
});

describe('update_scheduled_task adds only what the chat has on', () => {
  async function savedTask(enabledTools) {
    return tasks.createTask(ada(), {
      name: 'Digest',
      instructions: 'Look up what is new.',
      appId: 'digest',
      schedule: DAILY,
      enabledTools
    });
  }

  it('refuses to add a tool the chat has off', async () => {
    const task = await savedTask(['lookup']);
    const result = await updateScheduledTask({
      taskId: task.id,
      tools: ['lookup', 'dangerous'],
      user: ada(),
      appConfig: DIGEST,
      chatToolSelection: { enabledTools: ['lookup'] },
      language: 'en'
    });
    assert.equal(result.error, true);
    assert.equal(result.code, 'TOOL_NOT_ON');
    assert.match(result.message, /in this chat/);
    await tasks.deleteTask(ada(), task.id);
  });

  it('proposes adding a tool the user switched on in the chat, and shows what it adds', async () => {
    const task = await savedTask(['lookup']);
    const result = await updateScheduledTask({
      taskId: task.id,
      tools: ['lookup', 'dangerous'],
      user: ada(),
      appConfig: DIGEST,
      chatToolSelection: { enabledTools: ['lookup', 'dangerous'] },
      language: 'en'
    });
    assert.equal(result.status, 'proposed');
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup', 'dangerous']);
    assert.equal(result.summary.toolChanges.added.length, 1);
    assert.deepEqual(result.summary.toolChanges.removed, []);
    await tasks.deleteTask(ada(), task.id);
  });

  it('always lets a change remove tools', async () => {
    const task = await savedTask(['lookup', 'dangerous']);
    const result = await updateScheduledTask({
      taskId: task.id,
      tools: ['lookup'],
      user: ada(),
      appConfig: { id: 'plain' },
      chatToolSelection: null,
      language: 'en'
    });
    assert.equal(result.status, 'proposed');
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
    assert.equal(result.summary.toolChanges.removed.length, 1);
    await tasks.deleteTask(ada(), task.id);
  });

  it('refuses an addition from a chat of another app', async () => {
    const task = await savedTask(['lookup']);
    const result = await updateScheduledTask({
      taskId: task.id,
      tools: ['lookup', 'dangerous'],
      user: ada(),
      appConfig: { id: 'plain' },
      chatToolSelection: { enabledTools: ['lookup', 'dangerous'] },
      language: 'en'
    });
    assert.equal(result.code, 'TOOL_NOT_ON');
    assert.match(result.message, /in a chat of Digest/);
    await tasks.deleteTask(ada(), task.id);
  });
});

describe('update_scheduled_task moving a task to another app', () => {
  async function plainTask() {
    // A task without a tool list of its own: it runs with its app's defaults.
    return tasks.createTask(ada(), {
      name: 'Plain task',
      instructions: 'Answer.',
      appId: 'plain',
      schedule: DAILY
    });
  }

  it("starts the task with what this chat has on, for the chat's own app", async () => {
    const task = await plainTask();
    const result = await updateScheduledTask({
      taskId: task.id,
      appId: 'digest',
      user: ada(),
      appConfig: DIGEST,
      chatToolSelection: { enabledTools: ['lookup'] },
      language: 'en'
    });
    assert.equal(result.status, 'proposed');
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
    assert.equal(result.scheduledTaskProposal.draft.websearchEnabled, false);
    // Nothing was on before the move: the card shows it all as added.
    assert.deepEqual(
      result.summary.toolChanges.added.map(row => row.id).length,
      result.summary.integrations.length
    );
    assert.ok(result.summary.integrations.length > 0);
    await tasks.deleteTask(ada(), task.id);
  });

  it('never takes a tool this chat has off, and says so', async () => {
    const task = await plainTask();
    const result = await updateScheduledTask({
      taskId: task.id,
      appId: 'digest',
      tools: ['lookup', 'dangerous'],
      user: ada(),
      appConfig: DIGEST,
      chatToolSelection: { enabledTools: ['lookup'] },
      language: 'en'
    });
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
    assert.match(
      result.message,
      /Left out because they are not switched on in this chat: dangerous/
    );
    await tasks.deleteTask(ada(), task.id);
  });

  it("starts from the app's defaults from a chat of another app, and shows them", async () => {
    const task = await plainTask();
    const result = await updateScheduledTask({
      taskId: task.id,
      appId: 'digest',
      user: ada(),
      appConfig: { id: 'notools' },
      chatToolSelection: { enabledTools: [] },
      language: 'en'
    });
    assert.equal(result.status, 'proposed');
    // DIGEST makes `dangerous` available only: it is not on by default.
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
    assert.equal(result.summary.toolChanges.added.length, 1);
    await tasks.deleteTask(ada(), task.id);
  });

  it('refuses an app that is not available', async () => {
    const task = await plainTask();
    const result = await updateScheduledTask({
      taskId: task.id,
      appId: 'no-such-app',
      user: ada(),
      appConfig: DIGEST,
      chatToolSelection: null,
      language: 'en'
    });
    assert.equal(result.code, 'APP_NOT_AVAILABLE');
    await tasks.deleteTask(ada(), task.id);
  });
});

describe('an app id with spaces is checked like the app', () => {
  it('copies the chat’s tools for a padded app id of the same app', async () => {
    const result = await propose({
      appId: ' digest ',
      tools: ['lookup', 'dangerous'],
      chatToolSelection: { enabledTools: ['lookup'] }
    });
    assert.equal(result.status, 'proposed');
    assert.deepEqual(result.scheduledTaskProposal.draft.enabledTools, ['lookup']);
  });

  it('still refuses an addition the chat has off', async () => {
    const task = await tasks.createTask(ada(), {
      name: 'Digest',
      instructions: 'Look up what is new.',
      appId: 'digest',
      schedule: DAILY,
      enabledTools: ['lookup']
    });
    const result = await updateScheduledTask({
      taskId: task.id,
      appId: ' digest ',
      tools: ['lookup', 'dangerous'],
      user: ada(),
      appConfig: DIGEST,
      chatToolSelection: { enabledTools: ['lookup'] },
      language: 'en'
    });
    assert.equal(result.code, 'TOOL_NOT_ON');
    await tasks.deleteTask(ada(), task.id);
  });
});

describe('a task saves a long explicit tool list', () => {
  const create = enabledTools =>
    tasks.createTask(ada(), {
      name: 'Digest',
      instructions: 'Look up what is new.',
      appId: 'digest',
      schedule: DAILY,
      enabledTools
    });

  it('accepts more than a hundred ids (two large MCP integrations)', async () => {
    const task = await create(Array.from({ length: 150 }, () => 'lookup'));
    assert.deepEqual(task.enabledTools, ['lookup']);
    await tasks.deleteTask(ada(), task.id);
  });

  it('still refuses an absurdly long list', async () => {
    await assert.rejects(
      create(Array.from({ length: 1001 }, () => 'lookup')),
      error => error.code === 'INVALID_TASK'
    );
  });
});
