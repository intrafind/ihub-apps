// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a task ended, asked after an answer that did not say it
 * (`agents/endQuestion.js`), and when `finishRunSeam` asks.
 *
 * Run: node --test server/tests/agents/endQuestion.test.js
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  END_QUESTION_SCHEMA,
  endQuestion,
  endQuestionMessages
} from '../../services/agents/endQuestion.js';
import { abortCause, abortReason } from '../../services/chat/abortCause.js';
import { finishRunSeam } from '../../services/agents/finishRunSeam.js';
import { peekRunEnd, rememberRunEnd, resetRunEnds } from '../../services/agents/agentRunEnd.js';
import { runLogEventDataSchemas } from '../../services/loop/contracts/runLogEvents.js';

const ANSWER = 'I cannot book flights: I have no access to a booking system.';
const BLOCKED = { endState: 'blocked', reason: 'missing_access', action: 'Book it yourself.' };
const DONE = { endState: 'done', reason: 'none', action: '' };

function setup(reply, beforeReply = () => {}) {
  const calls = [];
  const events = [];
  const llm = {
    complete: async params => {
      calls.push(params);
      if (reply instanceof Error) throw reply;
      await beforeReply();
      return {
        content: typeof reply === 'string' ? reply : JSON.stringify(reply),
        usage: { promptTokens: 300, completionTokens: 30, totalTokens: 330 }
      };
    }
  };
  const { askEnd: ask, isAnswer } = endQuestion({
    model: { id: 'm' },
    user: { id: 'ada' },
    llm,
    language: 'en',
    chatId: 'c',
    appId: 'agt'
  });
  const ctx = {
    runId: 'run-1',
    ledgerId: 'run-1',
    iteration: 2,
    messages: [
      { role: 'system', content: 'SECRET SYSTEM PROMPT' },
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'user', content: 'Book me a flight.' },
      { role: 'user', content: 'a nudge', _nudge: true },
      { role: 'tool', content: 'a tool result' }
    ],
    runLog: { append: (id, type, data) => events.push({ type, data }) }
  };
  return { ask, isAnswer, ctx, calls, events };
}

describe('the question how a task ended', () => {
  beforeEach(() => resetRunEnds());

  it('keeps the end the model names, with the answer as its result', async () => {
    const { ask, ctx, calls, events } = setup(BLOCKED);
    await ask(ctx, ANSWER);
    assert.deepEqual(peekRunEnd('run-1'), { ...BLOCKED, result: ANSWER, open: [] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.tools, undefined);
    assert.deepEqual(calls[0].options.user, { id: 'ada' });
    assert.equal(calls[0].telemetry.autoRun, false);
    assert.equal(events[0].type, 'agent/end');
    const data = runLogEventDataSchemas['agent/end'].parse(events[0].data);
    assert.equal(data.endState, 'blocked');
    assert.equal(data.usage.totalTokens, 330);
    assert.doesNotMatch(JSON.stringify(events), /flight|Book it/, 'no words of the chat');
  });

  it('sends only the last request and the answer', () => {
    const { ctx } = setup(BLOCKED);
    const sent = JSON.stringify(endQuestionMessages(ctx.messages, ANSWER));
    assert.match(sent, /Book me a flight/);
    assert.doesNotMatch(sent, /SECRET|Earlier|nudge|tool result/);
    const long = endQuestionMessages(
      [{ role: 'user', content: 'x'.repeat(50_000) }],
      'y'.repeat(50_000)
    );
    assert.ok(long[1].content.length < 10_000);
  });

  it('does not ask when the run named its end, or was stopped', async () => {
    const { ask, ctx, calls } = setup(BLOCKED);
    rememberRunEnd('run-1', { endState: 'done', result: 'x', open: [] });
    await ask(ctx, ANSWER);
    resetRunEnds();
    await ask({ ...ctx, signal: AbortSignal.abort() }, ANSWER);
    await ask(ctx, '   ');
    assert.equal(calls.length, 0);
  });

  it('leaves the end open when the question fails or the reply is no end', async () => {
    for (const reply of [new Error('down'), 'sure!', { endState: 'blocked', reason: 'none' }]) {
      const { ask, ctx, events } = setup(reply);
      await ask(ctx, ANSWER);
      assert.equal(peekRunEnd('run-1'), null);
      assert.equal(events[0].data.endState, null);
      runLogEventDataSchemas['agent/end'].parse(events[0].data);
    }
  });

  it('drops the reason and the action of a task that is done', async () => {
    const { ask, ctx } = setup('```json\n{"endState":"done","reason":"none","action":""}\n```');
    await ask(ctx, 'Yes.');
    assert.deepEqual(peekRunEnd('run-1'), { endState: 'done', result: 'Yes.', open: [] });
    assert.ok(END_QUESTION_SCHEMA.required.includes('complete'));
  });

  it('tells an answer from a remark, and leaves the end the agent named', async () => {
    const verdict = async reply => {
      const { isAnswer, ctx, events } = setup(reply);
      const result = await isAnswer(ctx, 'Let me check the earlier chats.');
      assert.equal(peekRunEnd('run-1'), null);
      assert.equal(runLogEventDataSchemas['agent/end'].parse(events[0].data).about, 'answer');
      return result;
    };
    assert.equal(await verdict({ ...DONE, complete: true }), true);
    assert.equal(await verdict({ ...DONE, complete: false }), false);
    assert.equal(await verdict(DONE), false);
    // An end that is not usable (blocked without an action) does not hide the verdict.
    assert.equal(await verdict({ ...BLOCKED, action: '', complete: true }), true);
    assert.equal(await verdict(new Error('down')), false);
  });

  it('stops with a run that is stopped meanwhile, and keeps the answer when the time is up', async () => {
    const askWhile = async reason => {
      const { ask, ctx } = setup(new Error('aborted'));
      const controller = new AbortController();
      ctx.signal = controller.signal;
      const asking = ask(ctx, ANSWER);
      controller.abort(reason);
      await asking;
      assert.equal(peekRunEnd('run-1'), null);
    };
    await assert.rejects(askWhile(abortReason(abortCause('user_stop'))), { name: 'AbortError' });
    await askWhile(abortReason(abortCause('time_limit')));
    await askWhile(Object.assign(new Error('time'), { providerCode: 'WALL_CLOCK' }));
  });

  it('takes no reply that arrives after the run was stopped', async () => {
    const controller = new AbortController();
    const { ask, ctx } = setup(BLOCKED, () =>
      controller.abort(abortReason(abortCause('user_stop')))
    );
    ctx.signal = controller.signal;
    await assert.rejects(ask(ctx, ANSWER), { name: 'AbortError' });
    assert.equal(peekRunEnd('run-1'), null);
  });

  it('reads the request with what the person added meanwhile', () => {
    const [, { content }] = endQuestionMessages(
      [
        { role: 'user', content: 'Earlier question' },
        { role: 'user', content: 'Book me a flight.' },
        { role: 'user', content: 'Also give the prices.', _steer: true },
        { role: 'user', content: 'a checkpoint', _checkpoint: true },
        { role: 'user', content: 'a nudge', _nudge: true }
      ],
      ANSWER
    );
    assert.match(content, /<request>\nBook me a flight\.\n\nAlso give the prices\.\n<\/request>/);
  });

  it('goes to the model that answers now', async () => {
    const { ask, ctx, calls } = setup(BLOCKED);
    await ask({ ...ctx, answeringModel: { id: 'backup' } }, ANSWER);
    assert.equal(calls[0].model.id, 'backup');
  });

  it('is asked after an answer, but not for a goal or with the tokens used up', async () => {
    const asked = [];
    const question = {
      askEnd: async (ctx, answer) => asked.push(answer),
      isAnswer: async () => false
    };
    const ctx = { disabledTools: new Set() };
    await finishRunSeam({ question }).onAnswer(ctx, { stepText: 'A', content: 'intro A' });
    await finishRunSeam({ question }).onAnswer(ctx, { stepText: 'B', budgetReason: 'tokens' });
    // The rounds ended the run, and its last answer used up the tokens.
    await finishRunSeam({ question }).onAnswer(
      { ...ctx, tokensUsedUp: true },
      { stepText: 'D', budgetReason: 'rounds' }
    );
    await finishRunSeam().onAnswer(ctx, { stepText: 'C' });
    assert.deepEqual(asked, ['A']);
  });

  it('is counted by end state only', async () => {
    const { initializeMetrics, METRIC_LABEL_KEYS } = await import('../../telemetry/metrics.js');
    const counted = [];
    const instrument = name => ({
      add: (value, labels) => name === 'ihub.agents.end_questions' && counted.push(labels),
      record: () => {}
    });
    initializeMetrics({
      getMeter: () => ({
        createHistogram: instrument,
        createCounter: instrument,
        createUpDownCounter: instrument,
        createObservableGauge: () => ({ addCallback: () => {} })
      })
    });
    for (const reply of [BLOCKED, new Error('down')]) {
      resetRunEnds();
      const { ask, ctx } = setup(reply);
      await ask(ctx, ANSWER);
    }
    assert.deepEqual(counted, [
      { 'ihub.agent.end_state': 'blocked' },
      { 'ihub.agent.end_state': 'failed' }
    ]);
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent.end_state'));
  });
});
