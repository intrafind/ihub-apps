// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Engine } from './engine.mjs';
import { createServer, createTokenizer } from './serve.mjs';

/** One token per character, so that no Python is needed. */
const codes = text => [...text].map(letter => letter.codePointAt(0));
const tokenizer = {
  prompt: async body => ({
    ids: codes(body.messages.map(m => `${m.role}:${m.content}\n`).join(''))
  }),
  answer: async text => ({ ids: codes(text.slice(0, 40)), pieces: [...text.slice(0, 40)] })
};
const engine = new Engine();
const server = createServer({ engine, tokenizer, model: 'sim', maxModelLen: 5000 });
let url;

before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const chat = (content, options = {}, init = {}) =>
  fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({ messages: [{ role: 'user', content }], ...options }),
    ...init
  });

test('streams an answer token by token, with usage, in the time the card needs', async () => {
  const started = performance.now();
  const res = await chat('a'.repeat(2000), {
    stream: true,
    stream_options: { include_usage: true }
  });
  const events = (await res.text()).split('\n\n').filter(Boolean);
  const took = performance.now() - started;
  assert.equal(events.at(-1), 'data: [DONE]');
  const data = events.slice(0, -1).map(event => JSON.parse(event.slice(6)));
  const text = data.map(d => d.choices[0]?.delta.content ?? '').join('');
  assert.equal(text.length, 40);
  assert.equal(data.at(-1).usage.completion_tokens, 40);
  assert.equal(data.at(-1).usage.prompt_tokens, 2006);
  assert.ok(took > 500, `2,000 prompt tokens and 40 steps took only ${took} ms`);
});

test('the same prompt again is answered from the cache, and the metrics say so', async () => {
  const again = await (await chat('a'.repeat(2000))).json();
  assert.equal(again.usage.prompt_tokens_details.cached_tokens, 1056);
  const text = await (await fetch(`${url}/metrics`)).text();
  assert.match(text, /^vllm:num_requests_running\{[^}]*\} 0$/m);
  assert.match(text, /^vllm:prompt_tokens_total\{[^}]*\} 4012$/m);
  assert.match(text, /^vllm:prefix_cache_hits_total\{[^}]*\} 1056$/m);
});

test('a prompt that is too long is refused', async () => {
  assert.equal((await chat('b'.repeat(6000))).status, 400);
});

test('a client that hangs up frees the card', async () => {
  const abort = new AbortController();
  const res = await chat('c'.repeat(3000), { stream: true }, { signal: abort.signal });
  assert.equal(res.status, 200);
  abort.abort();
  const until = performance.now() + 2000;
  while (!engine.idle && performance.now() < until) await new Promise(r => setTimeout(r, 10));
  assert.ok(engine.idle);
  assert.equal(engine.pool.used, 0);
});

test('a request after the token counter has ended fails at once', async () => {
  // `node` cannot run qwen.py: it ends right away.
  const broken = createTokenizer({ python: process.execPath, qwenDir: '/nowhere', quiet: true });
  await assert.rejects(broken.prompt({ messages: [] }));
  await assert.rejects(broken.prompt({ messages: [] }), /token counter/);
});
