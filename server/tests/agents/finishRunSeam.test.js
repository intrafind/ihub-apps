// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When a call of `finish_run` ends the turn (`agents/finishRunSeam.js`), on
 * the real agent loop with a scripted model.
 *
 * Run: node --test server/tests/agents/finishRunSeam.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AgentLoop } from '../../services/loop/AgentLoop.js';
import { finishRunSeam } from '../../services/agents/finishRunSeam.js';
import { MODELS, makeClient, sseResponse } from '../loop/helpers/llmFixtures.js';

const ANSWER = 'Acme has the most open tickets: three.';
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const tool = id => ({ id, name: id, description: id, parameters: { type: 'object' } });

/** A turn of the scripted model: text, and calls as `[name, args]`. */
function turn(text, ...calls) {
  const delta = {
    ...(text ? { content: text } : {}),
    ...(calls.length
      ? {
          tool_calls: calls.map(([name, args], index) => ({
            index,
            id: `call_${name}_${index}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args || {}) }
          }))
        }
      : {})
  };
  return [
    { choices: [{ index: 0, delta, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] },
    '[DONE]'
  ];
}

/** Runs the script; answers the result and the tools each model call was offered. */
async function run(script, { goal = null, maxToolRounds = 8, maxTokensPerRun } = {}) {
  const judged = [];
  // Only the whole answer counts as one, as the question to the model finds it.
  const question = {
    isAnswer: async (ctx, text) => {
      judged.push(text);
      return text === ANSWER;
    },
    askEnd: async () => {}
  };
  const turns = [...script];
  const offered = [];
  const { client } = makeClient({
    maxRetries: 0,
    transport: async request => {
      const body = typeof request.body === 'string' ? JSON.parse(request.body) : request.body;
      offered.push((body.tools || []).map(item => item.id || item.function.name));
      return sseResponse(turns.shift());
    }
  });
  const loop = new AgentLoop({
    llmClient: client,
    logger: quiet,
    seams: goal ? [finishRunSeam(), goal] : [finishRunSeam({ question })]
  });
  const result = await loop.run({
    model: MODELS.openai,
    messages: [{ role: 'user', content: 'Who has the most open tickets?' }],
    tools: [tool('finish_run'), tool('search_chats')],
    executeTool: async (call, { toolId }) =>
      toolId === 'finish_run' ? { recorded: true, endState: 'done' } : { results: [] },
    policies: { budgets: { maxToolRounds, ...(maxTokensPerRun ? { maxTokensPerRun } : {}) } }
  });
  if (result.error) throw result.error;
  return { result, offered, judged };
}

describe('finish_run and the end of the turn', () => {
  it('ends with the call when its message holds the answer', async () => {
    const { result, offered } = await run([
      turn(ANSWER, ['finish_run', { endState: 'done' }]),
      turn('never asked for')
    ]);
    assert.equal(offered.length, 1);
    assert.equal(result.status, 'completed');
    assert.equal(result.finishReason, 'stop');
    assert.equal(result.content, ANSWER);
    assert.equal(result.answerText, ANSWER);
  });

  it('asks for the answer after a call that came first', async () => {
    const { result, offered } = await run([
      turn('', ['finish_run', { endState: 'done' }]),
      turn(ANSWER)
    ]);
    assert.equal(offered.length, 2);
    assert.equal(result.content, ANSWER);
  });

  it('judges no text once the run used up its tokens', async () => {
    const { result, judged } = await run(
      [turn(ANSWER, ['finish_run', { endState: 'done' }]), turn(ANSWER)],
      { maxTokensPerRun: 1 }
    );
    assert.deepEqual(judged, []);
    assert.equal(result.budgetReason, 'tokens');
    assert.equal(result.answerText, ANSWER);
  });

  it('asks for the answer when the text next to the call is only a remark', async () => {
    const { result, judged } = await run([
      turn('I have what I need. ', ['finish_run', { endState: 'done' }]),
      turn(ANSWER)
    ]);
    assert.deepEqual(judged, ['I have what I need.']);
    assert.equal(result.answerText, ANSWER);
  });

  it('withholds the tool from a model that repeats the call without an answer', async () => {
    const call = turn('', ['finish_run', { endState: 'done' }]);
    const { offered, result } = await run([call, call, turn(ANSWER)]);
    assert.deepEqual(offered[1], ['finish_run', 'search_chats']);
    assert.deepEqual(offered[2], ['search_chats']);
    assert.equal(result.answerText, ANSWER);
  });

  it('goes on when the message also calls another tool', async () => {
    const { offered } = await run([
      turn(ANSWER, ['finish_run', { endState: 'done' }], ['search_chats', {}]),
      turn(ANSWER)
    ]);
    assert.equal(offered.length, 2);
  });

  it('leaves the answer of a goal to its check, and offers the tool again after it', async () => {
    let asked = 0;
    const goal = {
      name: 'goal-stand-in',
      onAnswer: () => {
        asked += 1;
        return asked === 1 ? { handled: true, retry: 'Not met yet.', keep: true } : null;
      }
    };
    const call = turn('', ['finish_run', { endState: 'done' }]);
    const { offered } = await run(
      [call, call, turn(ANSWER), turn(ANSWER, ['finish_run', { endState: 'done' }]), turn(ANSWER)],
      { goal }
    );
    assert.equal(asked, 2);
    assert.deepEqual(offered[2], ['search_chats']);
    assert.deepEqual(offered[3], ['finish_run', 'search_chats']);
  });
});
