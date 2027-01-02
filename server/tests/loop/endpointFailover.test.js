// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One model on two local OpenAI-compatible servers, called through the real
 * client, adapter and transport.
 */
import '../support/scratchContents.js';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const { default: configCache } = await import('../../configCache.js');
const { default: tokenStorageService } = await import('../../services/TokenStorageService.js');
const { LLMClient } = await import('../../services/loop/LLMClient.js');
const { rankEndpoints, resetEndpointHealthForTests } =
  await import('../../services/loop/endpointRoute.js');
const { resetEndpointLoadForTests } = await import('../../services/loop/endpointLoad.js');
const { GenAIInstrumentation } = await import('../../telemetry/GenAIInstrumentation.js');
const { captureRunLog } = await import('./helpers/llmFixtures.js');

const messages = [{ role: 'user', content: 'hi' }];
const delta = content => `data: ${JSON.stringify({ choices: [{ index: 0, delta: content }] })}\n\n`;
const DONE = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

/** A vLLM stand-in. `behaviour` says how it answers; `requests` is what it got. */
async function startServer(name, tls) {
  const server = { name, behaviour: 'answer', requests: [] };
  const handler = (req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      server.requests.push({ url: req.url, headers: req.headers, body });
      if (server.behaviour === 'reset') return req.socket.destroy();
      if (typeof server.behaviour === 'number') {
        res.writeHead(server.behaviour, { 'Content-Type': 'application/json' });
        return res.end('{"error":{"message":"no"}}');
      }
      if (!JSON.parse(body).stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({ choices: [{ message: { content: name }, finish_reason: 'stop' }] })
        );
      }
      // Like vLLM: headers and the role first, the text once it is generated.
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(delta({ role: 'assistant', content: '' }));
      setTimeout(() => {
        if (server.behaviour === 'dies-before-text') return req.socket.destroy();
        if (server.behaviour === 'stalls') return undefined;
        const frame = /^frame-(.+)$/.exec(server.behaviour)?.[1];
        if (frame) {
          const error = Number(frame) ? { code: Number(frame) } : { type: frame };
          return res.end(`data: ${JSON.stringify({ error: { message: 'no', ...error } })}\n\n`);
        }
        res.write(delta({ content: name }));
        setTimeout(() => {
          if (server.behaviour === 'dies-mid-answer') return req.socket.destroy();
          res.end(DONE);
        }, 20);
      }, 20);
    });
  };
  const node = tls ? https.createServer(tls, handler) : http.createServer(handler);
  await new Promise(resolve => node.listen(0, '127.0.0.1', resolve));
  server.port = node.address().port;
  server.close = () => {
    node.closeAllConnections();
    return new Promise(resolve => node.close(resolve));
  };
  return server;
}

const PLATFORM = { proxy: { enabled: false } };

function useModel(endpoints, extra = {}) {
  const model = {
    id: 'qwen',
    provider: 'openai',
    modelId: 'qwen',
    enabled: true,
    endpoints,
    ...extra
  };
  configCache.cache.set('config/platform.json', { data: PLATFORM });
  configCache.cache.set('config/models.json', { data: [model] });
  configCache.cache.set('config/providers.json', { data: [] });
  return model;
}

let slept;
const makeClient = (opts = {}) =>
  new LLMClient({
    quota: null,
    usage: null,
    guardrail: null,
    contentGuardrails: null,
    getInstrumentation: () => null,
    debugDumps: false,
    sleep: async ms => void slept.push(ms),
    ...opts
  });

const ask = (model, chatId, params = {}, client = makeClient()) =>
  client.complete({ model, messages, telemetry: { chatId }, ...params });

let gpus;
let model;

before(async () => {
  await tokenStorageService.initializeEncryptionKey();
  gpus = [await startServer('gpu-0'), await startServer('gpu-1')];
});
after(() => Promise.all(gpus.map(gpu => gpu.close())));

beforeEach(() => {
  resetEndpointHealthForTests();
  resetEndpointLoadForTests();
  slept = [];
  for (const gpu of gpus) Object.assign(gpu, { behaviour: 'answer', requests: [] });
  model = useModel(
    gpus.map(({ port }) => ({ url: `http://127.0.0.1:${port}/v1/chat/completions` }))
  );
});

/** The server a chat goes to first, and the other one. */
function serversOf(chat) {
  const [first, second] = rankEndpoints(model.endpoints, chat);
  return [gpus[first], gpus[second]];
}

describe('a model on two servers', () => {
  it('keeps each chat on one server and uses both', async () => {
    const seen = new Set();
    for (let chat = 0; chat < 12; chat++) {
      const answers = [];
      for (let turn = 0; turn < 3; turn++) {
        answers.push((await ask(model, `chat-${chat}`)).content);
      }
      assert.equal(new Set(answers).size, 1);
      seen.add(answers[0]);
    }
    assert.equal(seen.size, 2);
  });

  const inTrouble = [
    'reset',
    500,
    503,
    429,
    'dies-before-text',
    'frame-503',
    'frame-429',
    'frame-server_error'
  ];
  for (const behaviour of inTrouble) {
    it(`goes on at the other server, without waiting, on: ${behaviour}`, async () => {
      const [first, second] = serversOf('c');
      first.behaviour = behaviour;
      assert.equal((await ask(model, 'c', { retries: 0 })).content, second.name);
      assert.deepEqual(slept, [], 'the retry budget is not used');
      // Known to be down now: the next call does not try it.
      assert.equal((await ask(model, 'c')).content, second.name);
      assert.equal(first.requests.length, 1);
    });
  }

  it('moves on when a server stalls after its preamble', async () => {
    const [first, second] = serversOf('c');
    first.behaviour = 'stalls';
    const client = makeClient({ streamIdleTimeoutMs: 100 });
    assert.equal((await ask(model, 'c', { retries: 0 }, client)).content, second.name);
    assert.equal((await ask(model, 'c')).content, second.name);
    assert.equal(first.requests.length, 1);
  });

  it('ends with the idle timeout when every server stalls', async () => {
    for (const gpu of gpus) gpu.behaviour = 'stalls';
    const client = makeClient({ streamIdleTimeoutMs: 50 });
    await assert.rejects(ask(model, 'c', { retries: 0 }, client), {
      code: 'TIMEOUT',
      providerCode: 'STREAM_IDLE_TIMEOUT'
    });
    assert.equal(gpus[0].requests.length + gpus[1].requests.length, 2);
  });

  it('does not move on when the caller stops or its deadline ends during a stall', async () => {
    const [first, second] = serversOf('c');
    first.behaviour = 'stalls';
    const signal = AbortSignal.timeout(80);
    await assert.rejects(ask(model, 'c', { signal, retries: 0 }), { code: 'ABORTED' });
    await assert.rejects(ask(model, 'c', { timeoutMs: 80, retries: 0 }), { code: 'TIMEOUT' });
    assert.equal(second.requests.length, 0);
  });

  it('does not fail over a request the server refused inside the stream', async () => {
    const [first, second] = serversOf('c');
    first.behaviour = 'frame-400';
    await assert.rejects(ask(model, 'c'), { providerCode: 'STREAM_ERROR' });
    assert.equal(second.requests.length, 0);
  });

  it('fails over a call without streaming', async () => {
    const [first, second] = serversOf('c');
    first.behaviour = 'reset';
    assert.equal((await ask(model, 'c', { stream: false, retries: 0 })).content, second.name);
  });

  it('does not repeat an answer that broke off after its first token', async () => {
    const [first, second] = serversOf('c');
    first.behaviour = 'dies-mid-answer';
    const stream = await makeClient().execute({ model, messages, telemetry: { chatId: 'c' } });
    let text = '';
    await assert.rejects(async () => {
      for await (const chunk of stream) text += chunk.content.join('');
    });
    assert.equal(text, first.name);
    assert.equal(second.requests.length, 0);
    // The server is skipped from now on all the same.
    assert.equal((await ask(model, 'c')).content, second.name);
  });

  it('does not fail over a request the server refused', async () => {
    const [first, second] = serversOf('c');
    first.behaviour = 400;
    await assert.rejects(ask(model, 'c'), { status: 400 });
    assert.equal(second.requests.length, 0);
  });

  it('retries with backoff once all servers failed, and names the one that failed last', async () => {
    for (const gpu of gpus) gpu.behaviour = 503;
    await assert.rejects(ask(model, 'c', { retries: 1 }), err => {
      assert.equal(err.status, 503);
      assert.ok(model.endpoints.some(({ url }) => url === err.endpointUrl));
      assert.equal(Object.keys(err).includes('endpointUrl'), false);
      return true;
    });
    assert.equal(slept.length, 1);
    assert.equal(gpus[0].requests.length + gpus[1].requests.length, 3);
  });

  it('comes back to work when a server that was down is up again', async () => {
    let clock = 0;
    resetEndpointHealthForTests({ clock: () => clock });
    const [first] = serversOf('c');
    first.behaviour = 'reset';
    await ask(model, 'c');
    first.behaviour = 'answer';
    clock += 30_000;
    let chat = 0;
    while (serversOf(`new-${chat}`)[0] !== first) chat += 1;
    assert.equal((await ask(model, `new-${chat}`)).content, first.name);
  });

  it('gives the place back when a caller stops reading', async () => {
    useModel(model.endpoints, { concurrency: 1 });
    const limited = configCache.getModels().data[0];
    const [first] = serversOf('c');
    for (let i = 0; i < 3; i++) {
      const stream = await makeClient().execute({
        model: limited,
        messages,
        telemetry: { chatId: 'c' }
      });
      for await (const chunk of stream) if (chunk.content.length) break;
    }
    assert.equal(first.requests.length, 3);
  });

  it('gives the place back when a caller stops before it reads', async () => {
    useModel(model.endpoints, { concurrency: 1 });
    const limited = configCache.getModels().data[0];
    const [first] = serversOf('c');
    const held = [];
    for (let i = 0; i < 3; i++) {
      const stop = new AbortController();
      const call = { model: limited, messages, telemetry: { chatId: 'c' }, signal: stop.signal };
      held.push(await makeClient().execute(call));
      stop.abort();
    }
    assert.equal(first.requests.length, 3);
    // Read after all, a stopped stream says that it was stopped.
    await assert.rejects(
      async () => {
        for await (const _chunk of held[0]);
      },
      { code: 'ABORTED' }
    );
  });

  it('sends each server its own key, else the key of the model', async () => {
    const encrypt = value => tokenStorageService.encryptString(value);
    const own = useModel(
      [{ ...model.endpoints[0], apiKey: encrypt('own-key') }, model.endpoints[1]],
      { apiKey: encrypt('model-key') }
    );
    await ask(own, 'c', { endpointIndex: 0 });
    await ask(own, 'c', { endpointIndex: 1 });
    assert.equal(gpus[0].requests[0].headers.authorization, 'Bearer own-key');
    assert.equal(gpus[1].requests[0].headers.authorization, 'Bearer model-key');
  });

  it('asks each server for the model name of its own, else that of the model', async () => {
    const own = useModel([{ ...model.endpoints[0], modelId: 'served-name' }, model.endpoints[1]], {
      provider: 'local'
    });
    await ask(own, 'c', { endpointIndex: 0 });
    await ask(own, 'c', { endpointIndex: 1 });
    assert.deepEqual(
      gpus.map(gpu => JSON.parse(gpu.requests[0].body).model),
      ['served-name', 'qwen']
    );
    // Also when a call moves from one to the other.
    gpus[0].behaviour = 'reset';
    gpus[1].requests = [];
    // The ports differ in every run, and with them the server a chat belongs to.
    const chats = Array.from({ length: 50 }, (_, at) => `chat-${at}`);
    await ask(
      own,
      chats.find(chat => serversOf(chat)[0] === gpus[0])
    );
    assert.equal(gpus[1].requests.length, 1);
    assert.ok(gpus[1].requests.every(({ body }) => JSON.parse(body).model === 'qwen'));
    assert.ok(gpus[0].requests.length > 1);
  });

  it('a pinned call (the admin test) reports its server instead of moving on', async () => {
    gpus[0].behaviour = 'reset';
    await assert.rejects(ask(model, 'c', { endpointIndex: 0, retries: 0 }));
    assert.equal(gpus[1].requests.length, 0);
  });

  it('names the endpoint in the run journal, and the one it moved to', async () => {
    const { runLog, events } = await captureRunLog();
    const [first, second] = serversOf('c');
    first.behaviour = 'reset';
    const stream = await makeClient({ runLog }).execute({
      model,
      messages,
      telemetry: { chatId: 'c', runId: 'run-endpoints-0001' }
    });
    for await (const _chunk of stream);
    const header = events.find(event => event.type === 'request/header').data;
    const retry = events.find(event => event.type === 'request/retry').data;
    const endpointOf = gpu => ({ index: gpus.indexOf(gpu), host: `127.0.0.1:${gpu.port}` });
    assert.deepEqual(header.endpoint, endpointOf(first));
    assert.deepEqual(retry.endpoint, endpointOf(second));
    assert.equal(retry.delayMs, 0);
  });

  it('numbers moves and retries in one sequence', async () => {
    const { runLog, events } = await captureRunLog();
    for (const gpu of gpus) gpu.behaviour = 'reset';
    const failing = ask(
      model,
      'c',
      { retries: 1, telemetry: { chatId: 'c', runId: 'run-endpoints-0002' } },
      makeClient({ runLog })
    );
    await assert.rejects(failing);
    const retries = events.filter(event => event.type === 'request/retry').map(({ data }) => data);
    assert.ok(
      retries.some(({ endpoint }) => endpoint) && retries.some(({ endpoint }) => !endpoint)
    );
    assert.deepEqual(
      retries.map(({ attempt }) => attempt),
      retries.map((_retry, at) => at + 1)
    );
  });
});

describe('telemetry of a call that moved', () => {
  it('names the server that answers on the span and the metrics', () => {
    const call = new GenAIInstrumentation().startCall({
      operation: 'chat',
      provider: 'openai',
      model: { modelId: 'qwen', url: 'http://gpu-0:8000/v1' }
    });
    const attributes = {};
    const events = [];
    call.span = {
      setAttributes: more => Object.assign(attributes, more),
      addEvent: (name, more) => events.push([name, more])
    };
    call.movedTo({ url: 'http://gpu-1:9000/v1', endpoint: { index: 1 } });
    assert.equal(call.metricAttributes['server.address'], 'gpu-1');
    assert.deepEqual(attributes, { 'server.address': 'gpu-1', 'server.port': 9000 });
    assert.deepEqual(events, [['ihub.llm.endpoint_switch', { 'ihub.model.endpoint': 1 }]]);
    // The port of the server before does not stay beside the new address.
    call.movedTo({ url: 'https://gpu-2/v1', endpoint: { index: 2 } });
    assert.deepEqual(attributes, { 'server.address': 'gpu-2', 'server.port': 443 });
  });
});

describe('a model with a url', () => {
  it('sends the same request as an endpoint does, and journals no endpoint', async () => {
    const { runLog, events } = await captureRunLog();
    const { endpoints, ...rest } = model;
    const single = { ...rest, url: endpoints[0].url };
    configCache.cache.set('config/models.json', { data: [single] });
    await ask(
      single,
      'c',
      { telemetry: { chatId: 'c', runId: 'run-single-000001' } },
      makeClient({ runLog })
    );
    const header = events.find(event => event.type === 'request/header').data;
    assert.equal('endpoint' in header, false);
    useModel(endpoints);
    await ask(model, 'c', { endpointIndex: 0 });
    const [plain, viaEndpoint] = gpus[0].requests;
    assert.equal(viaEndpoint.body, plain.body);
  });

  it('keeps its retries on its one server', async () => {
    const { endpoints, ...rest } = model;
    const single = { ...rest, url: endpoints[0].url };
    configCache.cache.set('config/models.json', { data: [single] });
    gpus[0].behaviour = 503;
    await assert.rejects(ask(single, 'c', { retries: 2 }), { status: 503 });
    assert.equal(gpus[0].requests.length, 3);
    assert.equal(slept.length, 2);
  });
});

const opensslAvailable = spawnSync('openssl', ['version']).status === 0;

describe(
  'endpoints with a self-signed certificate',
  { skip: opensslAvailable ? false : 'openssl is not installed' },
  () => {
    let secure;
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-endpoint-tls-'));

    before(async () => {
      const [key, cert] = ['key.pem', 'cert.pem'].map(file => path.join(scratch, file));
      const args = `req -x509 -newkey rsa:2048 -nodes -keyout ${key} -out ${cert} -days 1 -subj /CN=localhost`;
      const made = spawnSync('openssl', args.split(' '));
      if (made.status !== 0) throw new Error(`openssl failed: ${made.stderr}`);
      secure = await startServer('secure', {
        key: fs.readFileSync(key),
        cert: fs.readFileSync(cert)
      });
    });
    after(async () => {
      await secure?.close();
      fs.rmSync(scratch, { recursive: true, force: true });
    });

    it('is reached on a whitelisted host and refused on another', async () => {
      const twoHosts = useModel(
        ['localhost', '127.0.0.1'].map(host => ({
          url: `https://${host}:${secure.port}/v1/chat/completions`
        }))
      );
      configCache.cache.set('config/platform.json', {
        data: {
          ...PLATFORM,
          ssl: { ignoreInvalidCertificates: true, domainWhitelist: ['localhost'] }
        }
      });
      const pinned = { retries: 0 };
      const allowed = await ask(twoHosts, 'c', { ...pinned, endpointIndex: 0 });
      assert.equal(allowed.content, 'secure');
      await assert.rejects(ask(twoHosts, 'c', { ...pinned, endpointIndex: 1 }), err =>
        /certificate|self.signed/i.test(`${err.message} ${err.providerCode} ${err.cause?.code}`)
      );
    });
  }
);
