// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `policies.tools.choice: 'decide'`: the model is asked before the first step
 * whether to search the web. Driven through the real AgentLoop and LLMClient
 * with scripted provider responses (OpenAI wire).
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AgentLoop } from '../../services/loop/AgentLoop.js';
import { decisionMessages } from '../../services/loop/lookupDecision.js';
import { clearToolChoiceMemo } from '../../services/loop/toolChoice.js';
import { chatToolPolicies } from '../../services/chat/chatTurnPolicies.js';
import { decidesSearchFirst } from '../../../shared/modelCapabilities.js';
import { makeClient, sseResponse, textResponse, MODELS } from './helpers/llmFixtures.js';

const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
const turn = (delta, finish) => [
  { choices: [{ index: 0, delta, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: finish }], usage },
  '[DONE]'
];
const says = content => turn({ role: 'assistant', content }, 'stop');
const calls = (name, args = {}, finish = 'tool_calls') =>
  turn(
    {
      tool_calls: [
        {
          index: 0,
          id: 'c1',
          type: 'function',
          function: { name, arguments: JSON.stringify(args) }
        }
      ]
    },
    finish
  );

const search = {
  id: 'braveSearch',
  name: 'braveSearch',
  description: 'web',
  _integration: { action: 'search', definition: 'com.intrafind/brave-search' },
  parameters: { type: 'object', properties: { query: { type: 'string' } } }
};
const createFile = {
  id: 'create_file',
  name: 'create_file',
  description: 'file',
  parameters: { type: 'object', properties: {} }
};
const messages = [
  { role: 'system', content: 'A long system prompt' },
  { role: 'user', content: 'What is the minimum wage?' }
];
const offered = request => (request.body.tools || []).map(tool => tool.id);

async function run(script, overrides = {}) {
  const left = [...script];
  const requests = [];
  const ran = [];
  const ends = [];
  const noop = () => undefined;
  const { client } = makeClient({
    maxRetries: 0,
    transport: request => {
      requests.push(request);
      const next = left.shift();
      if (!next) throw new Error(`script exhausted after ${requests.length} calls`);
      return typeof next === 'function' ? next() : sseResponse(next);
    }
  });
  const loop = new AgentLoop({
    llmClient: client,
    logger: { debug: noop, info: noop, warn: noop, error: noop }
  });
  const result = await loop.run({
    model: { ...MODELS.openai, id: 'small' },
    messages,
    tools: [search, createFile],
    executeTool: async call => {
      ran.push(call.function.name);
      return { result: 'found' };
    },
    policies: { tools: { choice: 'decide' } },
    seams: [{ name: 'spy', stepEnd: (ctx, step) => void ends.push(step) }],
    ...overrides
  });
  return { result, requests, ran, ends };
}

beforeEach(() => clearToolChoiceMemo());

test('a search the model decides on is the first step of the turn', async () => {
  const { result, requests, ran } = await run([
    calls('braveSearch', { query: 'minimum wage' }),
    says('14.60')
  ]);
  assert.equal(result.content, '14.60');
  assert.equal(ran.length, 1);
  assert.equal(ran[0], 'braveSearch');

  // The question: only the search and the way out, a short prompt, a forced call.
  assert.equal(requests[0].body.toolChoice, 'required');
  assert.deepEqual(offered(requests[0]), ['braveSearch', 'answer_directly']);
  assert.ok(!JSON.stringify(requests[0].body.messages).includes('A long system prompt'));
  // The answer: the turn's own tools and the whole transcript, the search in it.
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.toolChoice, undefined);
  assert.deepEqual(offered(requests[1]), ['braveSearch', 'create_file']);
  assert.deepEqual(
    requests[1].body.messages.map(message => message.role),
    ['system', 'user', 'assistant', 'tool']
  );
  assert.equal(result.usage.promptTokens, 200, 'both calls count');
});

test('no search needed: the turn is the one without the question', async () => {
  const { result, requests, ends } = await run(
    [calls('answer_directly'), says('You are welcome')],
    {
      policies: { tools: { choice: 'decide' }, budgets: { maxToolRounds: 1 } }
    }
  );
  assert.equal(result.content, 'You are welcome');
  assert.equal(result.iterations, 1, 'the question costs no round');
  assert.equal(ends.length, 1);
  assert.deepEqual(offered(requests[1]), ['braveSearch', 'create_file']);
  assert.equal(requests[1].body.messages.length, messages.length);
  assert.ok(!JSON.stringify(result.messages).includes('answer_directly'));
  assert.equal(result.usage.promptTokens, 200);
});

test('a decision that uses up the tokens: one last call, without tools', async () => {
  const { result, requests } = await run([calls('answer_directly'), says('Short')], {
    policies: { tools: { choice: 'decide' }, budgets: { maxTokensPerRun: 105 } }
  });
  assert.equal(result.content, 'Short');
  assert.equal(requests.length, 2);
  assert.deepEqual(offered(requests[1]), []);
});

test('the decision does not have to fit the form of the answer', async () => {
  const { requests } = await run([calls('answer_directly'), says('{}')], {
    options: { responseSchema: { type: 'object', properties: {} } }
  });
  assert.equal(requests[0].body.responseSchema ?? null, null);
  assert.equal(requests[0].body.responseFormat ?? null, null);
  assert.equal(requests[1].body.responseFormat, 'json');
});

test('a message with only a picture: nothing is asked', async () => {
  const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } };
  const { result, requests } = await run([says('A cat')], {
    messages: [{ role: 'user', content: [picture] }]
  });
  assert.equal(result.content, 'A cat');
  assert.equal(requests.length, 1);
});

test('no usable decision: the turn goes on without', async () => {
  for (const first of [
    says('It was 12.82 in 2025'),
    calls('braveSearch', { query: 'half a que' }, 'length'),
    () => textResponse('{"error":{"message":"overloaded"}}', { status: 503 })
  ]) {
    const { result, requests, ran } = await run([first, says('hi')]);
    assert.equal(result.content, 'hi');
    assert.equal(requests.length, 2);
    assert.equal(ran.length, 0);
  }
});

test('a server that refuses a forced call is not asked again', async () => {
  const refuse = () =>
    textResponse('{"error":{"message":"tool_choice required is not supported"}}', { status: 400 });
  await run([refuse, says('hi')]);
  const { requests } = await run([says('hi again')]);
  assert.equal(requests.length, 1);
});

test('nothing is asked without a search engine, or when the turn already called a tool', async () => {
  const none = await run([says('hi')], { tools: [createFile] });
  assert.equal(none.requests.length, 1);
  const resumed = await run([says('hi')], {
    messages: [
      ...messages,
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c0', type: 'function', function: { name: 'create_file', arguments: '{}' } }
        ]
      },
      { role: 'tool', tool_call_id: 'c0', name: 'create_file', content: 'ok' }
    ]
  });
  assert.equal(resumed.requests.length, 1);
});

test('decisionMessages: the last messages, shortened, without loop-made ones', () => {
  const long = `START${'x'.repeat(20000)}END?`;
  const list = decisionMessages(
    [
      { role: 'system', content: 'secret' },
      ...Array.from({ length: 8 }, (_, i) => ({
        role: i % 2 ? 'assistant' : 'user',
        content: `message ${i}`
      })),
      { role: 'user', content: 'a nudge', _nudge: true },
      { role: 'user', content: [{ type: 'text', text: long }] }
    ],
    new Date('2027-01-02T10:00:00Z')
  );
  assert.equal(list.length, 6);
  assert.match(list[0].content, /2027-01-02/);
  assert.ok(!JSON.stringify(list).includes('secret'));
  assert.ok(!JSON.stringify(list).includes('a nudge'));
  assert.ok(list.at(-1).content.length < 6100);
  assert.match(list.at(-1).content, /^START[\s\S]*END\?$/);
  assert.equal(decisionMessages([{ role: 'assistant', content: 'hi' }]), null);
});

test('the setting: on for local models, and an app’s own tool choice wins', () => {
  assert.equal(decidesSearchFirst({ provider: 'local' }), true);
  assert.equal(decidesSearchFirst({ provider: 'local', decideSearchFirst: false }), false);
  assert.equal(decidesSearchFirst({ provider: 'openai' }), false);
  assert.equal(decidesSearchFirst({ provider: 'openai', decideSearchFirst: true }), true);
  const model = { provider: 'local' };
  assert.equal(chatToolPolicies({ app: {}, model, features: {} }).choice, 'decide');
  assert.equal(
    chatToolPolicies({ app: { toolChoice: 'auto' }, model, features: {} }).choice,
    'auto'
  );
});
