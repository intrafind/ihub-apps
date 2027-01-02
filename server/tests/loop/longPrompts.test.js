// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `oneLongPromptAtATime`: very long prompts run one after the other on a
 * server, and short ones pass them. Through the real client, adapter and
 * transport against a server that answers when the test says so.
 */
import '../support/scratchContents.js';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const { default: configCache } = await import('../../configCache.js');
const { default: tokenStorageService } = await import('../../services/TokenStorageService.js');
const { LLMClient } = await import('../../services/loop/LLMClient.js');
const { isLongPrompt, LONG_PROMPT_TOKENS } = await import('../../services/loop/longPrompts.js');

const { rankEndpoints } = await import('../../services/loop/endpointRoute.js');

const LONG = 'one two three '.repeat(LONG_PROMPT_TOKENS / 2);
const delta = content => `data: ${JSON.stringify({ choices: [{ index: 0, delta: content }] })}\n\n`;
const DONE = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

/** A model server: `open` holds, per question, how to end its answer. */
async function startServer() {
  const server = { open: new Map(), seen: [] };
  const node = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      const name = JSON.parse(body).messages.at(-1).content.slice(0, 1);
      server.seen.push(name);
      if (server.status) {
        res.writeHead(server.status, { 'Content-Type': 'application/json' });
        return res.end('{"error":{"message":"no"}}');
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(delta({ role: 'assistant', content: 'start' }));
      server.open.set(name, () => res.end(DONE));
      return undefined;
    });
  });
  await new Promise(resolve => node.listen(0, '127.0.0.1', resolve));
  server.url = `http://127.0.0.1:${node.address().port}/v1/chat/completions`;
  server.close = () => {
    node.closeAllConnections();
    return new Promise(resolve => node.close(resolve));
  };
  return server;
}

const client = new LLMClient({
  quota: null,
  usage: null,
  guardrail: null,
  contentGuardrails: null,
  getInstrumentation: () => null,
  debugDumps: false
});

let nextModel = 0;
function useModel(extra) {
  // An id of its own: places are counted per model.
  const model = {
    id: `qwen-${nextModel++}`,
    provider: 'local',
    modelId: 'qwen',
    enabled: true,
    oneLongPromptAtATime: true,
    ...extra
  };
  configCache.cache.set('config/platform.json', { data: { proxy: { enabled: false } } });
  configCache.cache.set('config/models.json', { data: [model] });
  configCache.cache.set('config/providers.json', { data: [] });
  return model;
}

const params = (model, name, text, more = {}) => ({
  model,
  messages: [{ role: 'user', content: `${name} ${text}` }],
  retries: 0,
  ...more
});
const ask = (...args) => client.complete(params(...args));

async function until(ready) {
  for (let i = 0; i < 200 && !ready(); i++) await new Promise(done => setTimeout(done, 10));
}

/** Wait until the server got these questions, and give others time to arrive too. */
async function arrived(server, ...names) {
  for (let i = 0; i < 200 && !names.every(name => server.open.has(name)); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual([...server.seen].sort(), [...names].sort());
}

let server;
let other;
before(async () => {
  await tokenStorageService.initializeEncryptionKey();
  server = await startServer();
  other = await startServer();
});
after(() => Promise.all([server.close(), other.close()]));
beforeEach(() => {
  for (const s of [server, other]) {
    s.open.clear();
    s.seen.length = 0;
    s.status = 0;
  }
});

it('counts tokens, not characters', () => {
  assert.equal(isLongPrompt([{ role: 'user', content: LONG }]), true);
  const chars = 'word '.repeat(LONG_PROMPT_TOKENS / 4);
  assert.ok(chars.length > LONG_PROMPT_TOKENS);
  assert.equal(isLongPrompt([{ role: 'user', content: chars }]), false);
  assert.equal(isLongPrompt([]), false);
  // Some emojis take more tokens than characters.
  const emojis = '🧑‍🚀'.repeat(7_800);
  assert.ok(emojis.length < LONG_PROMPT_TOKENS);
  assert.equal(isLongPrompt([{ role: 'user', content: emojis }]), true);
});

describe('one very long prompt at a time', () => {
  it('holds the second long prompt until the first has its whole answer; short ones pass', async () => {
    const model = useModel({ url: server.url });
    const a = ask(model, 'A', LONG);
    await arrived(server, 'A');
    const b = ask(model, 'B', LONG);
    const c = ask(model, 'c', 'short');
    await arrived(server, 'A', 'c');
    server.open.get('A')();
    await a;
    await arrived(server, 'A', 'B', 'c');
    server.open.get('B')();
    server.open.get('c')();
    await Promise.all([b, c]);
  });

  it('does nothing unless the model asks for it', async () => {
    const model = useModel({ url: server.url, oneLongPromptAtATime: undefined });
    const both = [ask(model, 'A', LONG), ask(model, 'B', LONG)];
    await arrived(server, 'A', 'B');
    for (const end of server.open.values()) end();
    await Promise.all(both);
  });

  it('gives the place on when a waiting call is stopped, and when the running one is', async () => {
    const model = useModel({ url: server.url });
    const stopA = new AbortController();
    const stopB = new AbortController();
    const a = assert.rejects(ask(model, 'A', LONG, { signal: stopA.signal }));
    await arrived(server, 'A');
    const b = assert.rejects(ask(model, 'B', LONG, { signal: stopB.signal }), { code: 'ABORTED' });
    const d = ask(model, 'D', LONG);
    await arrived(server, 'A');
    stopB.abort();
    await b;
    stopA.abort();
    await a;
    await arrived(server, 'A', 'D');
    server.open.get('D')();
    await d;
  });

  it('gives the place back after a failure, and when a stream is stopped before it is read', async () => {
    const model = useModel({ url: server.url });
    server.status = 400;
    await assert.rejects(ask(model, 'A', LONG));
    server.status = 0;
    server.open.set('A');
    const stop = new AbortController();
    await client.execute(params(model, 'B', LONG, { signal: stop.signal }));
    stop.abort();
    const d = ask(model, 'D', LONG);
    await arrived(server, 'A', 'B', 'D');
    server.open.get('D')();
    await d;
  });

  it('lets the model check of a guardrail pass: its call may hold the place', async () => {
    const model = useModel({ url: server.url });
    const a = ask(model, 'A', LONG);
    await arrived(server, 'A');
    const check = ask(model, 'C', LONG, { guardrailCall: true });
    await arrived(server, 'A', 'C');
    for (const end of server.open.values()) end();
    await Promise.all([a, check]);
  });

  it('takes no place on its server while it waits, so other chats stay there', async () => {
    const model = useModel({
      concurrency: 2,
      endpoints: [{ url: server.url }, { url: other.url }]
    });
    const home = rankEndpoints(model.endpoints, 'short-chat')[0];
    const [own, beside] = home === 0 ? [server, other] : [other, server];
    const sameHome = [];
    for (let i = 0; sameHome.length < 3; i++) {
      if (rankEndpoints(model.endpoints, `long-${i}`)[0] === home) sameHome.push(`long-${i}`);
    }
    const chat = chatId => ({ telemetry: { chatId } });
    const long = ['A', 'B', 'D'].map((name, i) => ask(model, name, LONG, chat(sameHome[i])));
    await arrived(own, 'A');
    const short = ask(model, 'c', 'short', chat('short-chat'));
    await arrived(own, 'A', 'c');
    assert.deepEqual(beside.seen, []);
    for (const name of ['c', 'A', 'B', 'D']) {
      await until(() => own.open.has(name));
      own.open.get(name)();
    }
    await Promise.all([...long, short]);
  });

  it('counts each server of a model on its own', async () => {
    const model = useModel({ endpoints: [{ url: server.url }, { url: other.url }] });
    const a = ask(model, 'A', LONG, { endpointIndex: 0 });
    const b = ask(model, 'B', LONG, { endpointIndex: 1 });
    await arrived(server, 'A');
    await arrived(other, 'B');
    server.open.get('A')();
    other.open.get('B')();
    await Promise.all([a, b]);
  });
});
