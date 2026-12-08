// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `strict` approval mode ("Always ask, every call"): no standing grant
 * lets a call through. In a chat, "allow for this chat" neither counts nor is
 * offered; in a scheduled run, "Always allow for this task" and earlier
 * approvals of the run do not count, and the call the owner just approved
 * runs once.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatApprovalOptions } from '../../services/chat/chatSeams.js';
import {
  scheduledApprovalSeam,
  standingGrantWithheld,
  taskApprovalDisplayData
} from '../../services/scheduler/tasks/runSeams.js';

const call = (id = 'call_1') => ({
  toolId: 'gh__delete_file',
  name: 'gh__delete_file',
  toolDef: { id: 'gh__delete_file' },
  call: { id },
  args: { path: 'README.md' }
});

const chatOptions = (extra = {}) =>
  chatApprovalOptions({
    chatId: 'c1',
    headless: false,
    grants: ['gh__delete_file'],
    buildLogData: () => ({}),
    logInteraction: async () => {},
    ...extra
  });

test('chat: a stored "allow for this chat" grant counts under always, not under strict', () => {
  const { isGranted } = chatOptions();
  assert.equal(isGranted(call(), {}, { approval: 'always' }), true);
  assert.equal(isGranted(call(), {}, { approval: 'strict' }), false);
});

test('chat: under strict the call a person just approved still runs, once', () => {
  const { isGranted } = chatOptions({
    approvedCall: { callId: 'call_1', args: { path: 'README.md' } }
  });
  const policy = { approval: 'strict' };
  assert.equal(isGranted(call('call_1'), {}, policy), true);
  assert.equal(isGranted(call('call_1'), {}, policy), false, 'once');
  assert.equal(isGranted(call('call_2'), {}, policy), false);
});

test('chat: the approval card of a strict call offers no "allow for this chat"', async () => {
  const raised = [];
  const interactionService = {
    raise: async interaction => {
      raised.push(interaction);
      throw new Error('stop here');
    }
  };
  const { raise } = chatOptions({ interactionService, runLog: null });
  const policy = { approval: 'strict', sideEffect: 'destructive', approvalSource: 'action' };
  await assert.rejects(() => raise(call(), { runId: 'r1', iteration: 0 }, policy));
  assert.deepEqual(raised[0].prompt.displayData.grants, []);

  raised.length = 0;
  await assert.rejects(() =>
    raise(call(), { runId: 'r1', iteration: 0 }, { ...policy, approval: 'always' })
  );
  assert.equal(raised[0].prompt.displayData.grants, undefined);
});

/** The seam's `preTool` with a stamped tool: null means the call runs. */
const scheduledGate = options => {
  const seam = scheduledApprovalSeam({
    raiseApproval: async () => ({ id: 'approval-1' }),
    ...options
  });
  return approval =>
    seam.preTool(
      { iteration: 0 },
      {
        ...call(),
        toolDef: {
          id: 'gh__delete_file',
          approval,
          approvalSource: 'action',
          sideEffect: 'destructive'
        }
      }
    );
};

test('scheduled run: the task allowlist counts under always, not under strict', async () => {
  const gate = scheduledGate({ allowedTools: new Set(['gh__delete_file']) });
  assert.equal(await gate('always'), null);
  assert.notEqual(await gate('strict'), null);
});

test('scheduled run: under strict the approved call runs once, the next one asks again', async () => {
  const gate = scheduledGate({
    allowedTools: new Set(['gh__delete_file']),
    approvedToolId: 'gh__delete_file'
  });
  assert.equal(await gate('strict'), null);
  assert.notEqual(await gate('strict'), null);
});

test('scheduled run: a strict approval withholds "Always allow for this task"', () => {
  const display = taskApprovalDisplayData({ toolId: 'gh__delete_file' }, { approval: 'strict' });
  assert.deepEqual(display.grants, []);
  assert.equal(standingGrantWithheld({ prompt: { displayData: display } }), true);
  const open = taskApprovalDisplayData({ toolId: 'gh__delete_file' }, { approval: 'always' });
  assert.equal(open.grants, undefined);
  assert.equal(standingGrantWithheld({ prompt: { displayData: open } }), false);
  assert.equal(standingGrantWithheld(null), false);
});
