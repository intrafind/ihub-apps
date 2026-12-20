// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An agent's to-do list (slice G "G1b", `agents/todoList.js`): the list a
 * call sends is checked, the seam sends the checked list for the call that set
 * it, and reminds the agent when open items go stale.
 *
 * Run: node --test server/tests/agents/todoList.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TODO_ITEMS,
  MAX_TODO_TEXT,
  STALE_TODO_NUDGE,
  normalizeTodos,
  lastTodosIn,
  openCount,
  todoSeam
} from '../../services/agents/todoList.js';
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { sseV2EventDataSchemas } from '../../services/loop/contracts/sseV2.js';
import { runLogEventDataSchemas } from '../../services/loop/contracts/runLogEvents.js';
import { projectLedgerEvent } from '../../services/loop/RunStream.js';

function context() {
  const frames = [];
  return {
    frames,
    ctx: {
      messages: [],
      meta: { stream: { emit: (type, data) => frames.push({ type, data }) } }
    }
  };
}

function call(items, { id = 'call-1', iteration = 2, toolId = 'todo_write' } = {}) {
  return { call: { id }, toolId, iteration, args: { items } };
}

describe('normalizeTodos', () => {
  it('keeps text and status, and cleans the text', () => {
    const checked = normalizeTodos([
      { text: '  Read\nthe tickets ', status: 'done', extra: 1 },
      { text: 'Write', status: 'pending' }
    ]);
    assert.deepEqual(checked, {
      ok: true,
      items: [
        { text: 'Read the tickets', status: 'done' },
        { text: 'Write', status: 'pending' }
      ]
    });
    assert.equal(openCount(checked.items), 1);
  });

  it('cuts a long text and refuses what is not a list', () => {
    const long = normalizeTodos([{ text: 'x'.repeat(MAX_TODO_TEXT + 50), status: 'pending' }]);
    assert.equal(long.items[0].text.length, MAX_TODO_TEXT);
    assert.equal(normalizeTodos('a list').ok, false);
    assert.equal(normalizeTodos([{ text: '', status: 'done' }]).ok, false);
    assert.equal(normalizeTodos([{ text: 'a', status: 'later' }]).ok, false);
    const tooMany = Array.from({ length: MAX_TODO_ITEMS + 1 }, () => ({
      text: 'a',
      status: 'pending'
    }));
    assert.equal(normalizeTodos(tooMany).ok, false);
    assert.equal(normalizeTodos([]).ok, true);
  });
});

describe('todoSeam', () => {
  it('sends the checked list for the call that set it, in the contract', () => {
    const seam = todoSeam();
    const { ctx, frames } = context();
    seam.postTool(ctx, call([{ text: 'Read', status: 'in_progress' }]), { rawResult: {} });
    assert.equal(frames.length, 1);
    assert.equal(frames[0].type, SSE_V2_EVENTS.TODO_UPDATED);
    assert.deepEqual(frames[0].data, {
      callId: 'call-1',
      step: 2,
      items: [{ text: 'Read', status: 'in_progress' }]
    });
    assert.ok(sseV2EventDataSchemas[SSE_V2_EVENTS.TODO_UPDATED].safeParse(frames[0].data).success);
  });

  it('sends nothing for another tool, a failed call or a bad list', () => {
    const seam = todoSeam();
    const { ctx, frames } = context();
    seam.postTool(ctx, call([{ text: 'a', status: 'done' }], { toolId: 'read_url' }), {});
    seam.postTool(ctx, call([{ text: 'a', status: 'done' }]), { error: new Error('x') });
    seam.postTool(ctx, call([{ text: 'a', status: 'done' }]), { rawResult: { error: true } });
    seam.postTool(ctx, call([{ text: 'a', status: 'soon' }]), {});
    assert.equal(frames.length, 0);
    assert.equal(seam.state().items, null);
  });

  it('reminds the agent once open items went stale, and not for a finished list', () => {
    const seam = todoSeam({ staleSteps: 2 });
    const { ctx } = context();
    seam.preStep(ctx);
    assert.equal(ctx.messages.length, 0, 'no list, no reminder');

    seam.postTool(ctx, call([{ text: 'Read', status: 'pending' }]), {});
    seam.stepEnd();
    seam.preStep(ctx);
    assert.equal(ctx.messages.length, 0);
    seam.stepEnd();
    seam.preStep(ctx);
    assert.equal(ctx.messages.length, 1);
    assert.equal(ctx.messages[0].role, 'user');
    assert.match(String(ctx.messages[0].content), /to-do list/);
    assert.ok(String(ctx.messages[0].content).includes(STALE_TODO_NUDGE.slice(0, 30)));
    seam.preStep(ctx);
    assert.equal(ctx.messages.length, 1, 'the count starts again');

    seam.postTool(ctx, call([{ text: 'Read', status: 'done' }], { id: 'call-2' }), {});
    seam.stepEnd();
    seam.stepEnd();
    seam.stepEnd();
    seam.preStep(ctx);
    assert.equal(ctx.messages.length, 1, 'every item done');
  });

  it('writes the list into the run ledger, and a re-sync sends it again', () => {
    const seam = todoSeam();
    const { ctx, frames } = context();
    const ledger = [];
    ctx.ledgerId = 'run-1';
    ctx.runLog = { append: (id, type, data) => ledger.push({ id, type, data }) };
    seam.postTool(ctx, call([{ text: 'Read', status: 'in_progress' }]), {});
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].type, RUN_LOG_EVENTS.TODO_LIST);
    assert.deepEqual(ledger[0].data, frames[0].data);
    assert.equal(
      runLogEventDataSchemas[RUN_LOG_EVENTS.TODO_LIST].safeParse(ledger[0].data).success,
      true
    );
    const replayed = projectLedgerEvent({ type: RUN_LOG_EVENTS.TODO_LIST, data: ledger[0].data });
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0].type, SSE_V2_EVENTS.TODO_UPDATED);
    assert.deepEqual(replayed[0].data.items, [{ text: 'Read', status: 'in_progress' }]);
  });

  it('names a call without a provider id by its index, as the tool row does', () => {
    const seam = todoSeam();
    const { ctx, frames } = context();
    seam.postTool(ctx, { call: { index: 3 }, toolId: 'todo_write', args: { items: [] } }, {});
    assert.equal(frames[0].data.callId, '3');
  });

  it('adds no reminder on a step where the loop forces the final answer', () => {
    const seam = todoSeam({ staleSteps: 1 });
    const { ctx } = context();
    seam.postTool(ctx, call([{ text: 'Read', status: 'pending' }]), {});
    seam.stepEnd();
    seam.preStep({ ...ctx, forceFinish: true, messages: ctx.messages });
    assert.equal(ctx.messages.length, 0);
    seam.preStep(ctx);
    assert.equal(ctx.messages.length, 1, 'reminded on the next step that may go on');
  });

  it('adds no reminder while the loop wraps up a nearly full context', () => {
    const seam = todoSeam({ staleSteps: 1 });
    const { ctx } = context();
    seam.postTool(ctx, call([{ text: 'Read', status: 'pending' }]), {});
    seam.stepEnd();
    seam.preStep({ ...ctx, compaction: { wrapUp: true }, messages: ctx.messages });
    assert.equal(ctx.messages.length, 0);
  });

  it('keeps reminding a continued run of the list its transcript holds', () => {
    const seam = todoSeam({ staleSteps: 1 });
    const { ctx } = context();
    const write = items => ({
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'c', function: { name: 'todo_write', arguments: JSON.stringify({ items }) } }
      ]
    });
    ctx.messages.push(write([{ text: 'Old', status: 'pending' }]));
    ctx.messages.push({ role: 'tool', tool_call_id: 'c', content: 'Saved.' });
    ctx.messages.push(write([{ text: 'Read', status: 'in_progress' }]));
    seam.preStep(ctx);
    assert.deepEqual(seam.state().items, [{ text: 'Read', status: 'in_progress' }]);
    seam.stepEnd();
    seam.preStep(ctx);
    assert.match(String(ctx.messages.at(-1).content), /to-do list/);
  });

  it('finds no list in a transcript without a valid todo_write call', () => {
    assert.equal(lastTodosIn([]), null);
    assert.equal(lastTodosIn(null), null);
    assert.equal(
      lastTodosIn([
        {
          role: 'assistant',
          tool_calls: [{ function: { name: 'todo_write', arguments: '{"items":[{"text":"a"}]}' } }]
        }
      ]),
      null
    );
  });

  it('reads arguments that came as text', () => {
    const seam = todoSeam();
    const { ctx, frames } = context();
    seam.postTool(
      ctx,
      { call: { id: 'c' }, toolId: 'todo_write', args: JSON.stringify({ items: [] }) },
      {}
    );
    assert.equal(frames.length, 1);
    assert.equal(frames[0].data.step, 0);
  });
});
