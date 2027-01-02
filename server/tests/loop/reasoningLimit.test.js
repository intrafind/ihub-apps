// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Reasoning that uses up the output limit: the loop asks once more without it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentLoop } from '../../services/loop/AgentLoop.js';
import { makeClient, sseResponse, MODELS } from './helpers/llmFixtures.js';

const turn = (delta, finish) => [
  { choices: [{ index: 0, delta, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: finish }] },
  '[DONE]'
];
const thinks = finish => turn({ role: 'assistant', reasoning_content: 'Let me see' }, finish);
const says = (content, finish = 'stop') => turn({ role: 'assistant', content }, finish);

async function run(script, model = { ...MODELS.openai, thinking: { enabled: true } }) {
  const left = [...script];
  const requests = [];
  const { client } = makeClient({
    maxRetries: 0,
    transport: request => {
      // A copy: the loop goes on writing into the same list of messages.
      requests.push(
        structuredClone({ body: { ...request.body, messages: request.body.messages } })
      );
      return sseResponse(left.shift());
    }
  });
  const silent = { debug() {}, info() {}, warn() {}, error() {} };
  const result = await new AgentLoop({ llmClient: client, logger: silent }).run({
    model,
    messages: [{ role: 'user', content: 'Hi' }]
  });
  return { result, requests };
}

test('no answer because of reasoning: asked again without reasoning', async () => {
  const { result, requests } = await run([thinks('length'), says('Hello')]);
  assert.equal(result.content, 'Hello');
  assert.equal(result.finishReason, 'stop');
  assert.deepEqual(
    requests.map(request => request.body.thinkingEnabled),
    [undefined, false]
  );
  assert.deepEqual(requests[1].body.messages, requests[0].body.messages);
});

test('asked again only once', async () => {
  const { result, requests } = await run([thinks('length'), thinks('length')]);
  assert.equal(result.finishReason, 'length');
  assert.equal(requests.length, 2);
});

test('an answer cut off at the limit stays as it is', async () => {
  const { result, requests } = await run([says('Half an ans', 'length')]);
  assert.equal(result.content, 'Half an ans');
  assert.equal(requests.length, 1);
});

test('a model without a reasoning setting is not asked again', async () => {
  const { requests } = await run([thinks('length')], MODELS.openai);
  assert.equal(requests.length, 1);
});
