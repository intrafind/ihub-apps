#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The simulated card as an OpenAI-compatible server in real time, with vLLM's
 * metric names. The load test runs against it unchanged:
 *
 *   node tests/load/gpu-sim/serve.mjs --qwen DIR --card today --port 8100
 *   LT_LLM_URL=http://127.0.0.1:8100 node tests/load/setup.mjs   # then run.mjs
 *
 *   --qwen    directory with the tokenizer files (see qwen.py)
 *   --python  a Python that has `transformers` (default: python3)
 *   --card    a name in cards.mjs, --set a=1,b=2 changes parameters
 *
 * Answers are random topic prose of 90 to 190 words. Every number a run against
 * this server gives is SIMULATED.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Engine, STEP_BUCKETS } from './engine.mjs';
import { answerText } from './recorder.mjs';
import { cardParams } from './replay.mjs';

const UNIT = 16;

/** Tokens from the real tokenizer, through one Python process that lives as long as the server. */
export function createTokenizer({ python = 'python3', qwenDir, quiet = false }) {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'qwen.py');
  const child = spawn(python, [script], {
    env: { ...process.env, QWEN_DIR: qwenDir },
    stdio: ['pipe', 'pipe', quiet ? 'ignore' : 'inherit']
  });
  const pending = [];
  let gone = null;
  const failAll = error => {
    gone = error;
    pending.splice(0).forEach(({ reject }) => reject(error));
  };
  child.on('error', failAll);
  child.on('exit', code => failAll(new Error(`the token counter ended (${code})`)));
  child.stdin.on('error', failAll);
  readline.createInterface({ input: child.stdout }).on('line', line => {
    const { resolve, reject } = pending.shift();
    const reply = JSON.parse(line);
    if (reply.error) reject(new Error(reply.error));
    else resolve(reply);
  });
  const ask = value =>
    new Promise((resolve, reject) => {
      if (gone) return reject(gone);
      pending.push({ resolve, reject });
      child.stdin.write(`${JSON.stringify(value)}\n`);
    });
  return {
    prompt: body => ask(body),
    answer: text => ask({ answer: text }),
    close: () => child.kill()
  };
}

/** Names every prefix of n × 16 tokens; equal names mean equal text. */
export function prefixKeys(ids) {
  const names = [];
  let last = '';
  const raw = Buffer.from(Int32Array.from(ids).buffer);
  for (let end = UNIT * 4; end <= raw.length; end += UNIT * 4) {
    const hash = crypto
      .createHash('sha1')
      .update(last)
      .update(raw.subarray(end - UNIT * 4, end));
    last = hash.digest('base64');
    names.push(last);
  }
  return tokens => names[tokens / UNIT - 1];
}

/** Lets the engine's steps take the time they say. */
export function createClock(engine) {
  let end = 0;
  let timer = null;
  const tick = () => {
    timer = null;
    const now = performance.now();
    // A step starts when the one before has ended, even when this process wakes up late.
    const start = now - end < 100 ? end : now;
    const step = engine.step(start);
    if (step) end = start + step.ms;
    else if (engine.idle) {
      // The next request must not start before it arrives.
      end = -Infinity;
      return;
    } else end = now + 1;
    timer = setTimeout(tick, Math.max(0, end - performance.now()));
  };
  return {
    wake: () => {
      if (!timer) timer = setTimeout(tick, 0);
    },
    stop: () => clearTimeout(timer)
  };
}

export function metricsText(engine, model) {
  const { totals } = engine;
  const { running, waiting, kvUsage } = engine.gauges();
  const values = {
    num_requests_running: ['gauge', running],
    num_requests_waiting: ['gauge', waiting],
    kv_cache_usage_perc: ['gauge', kvUsage],
    prompt_tokens_total: ['counter', totals.promptTokens],
    generation_tokens_total: ['counter', totals.generatedTokens],
    num_preemptions_total: ['counter', totals.preemptions],
    prompt_tokens_cached_total: ['counter', totals.hitTokens],
    prefix_cache_queries_total: ['counter', totals.promptTokens],
    prefix_cache_hits_total: ['counter', totals.hitTokens]
  };
  const { times } = engine;
  const labels = `engine="0",model_name="${model}"`;
  let below = 0;
  const steps = 'vllm:inter_token_latency_seconds';
  const histogram = [...STEP_BUCKETS, '+Inf'].map((le, i) => {
    below += times.steps[i];
    return `${steps}_bucket{${labels},le="${le}"} ${below}\n`;
  });
  const sums = {
    [`${steps}_sum`]: times.stepSum,
    [`${steps}_count`]: times.stepCount,
    'vllm:request_prefill_time_seconds_sum': times.prefillSum,
    'vllm:request_prefill_time_seconds_count': times.prefillCount
  };
  for (const [name, value] of Object.entries(sums)) histogram.push(`${name}{${labels}} ${value}\n`);
  const counters = Object.entries(values)
    .map(
      ([name, [type, value]]) => `# TYPE vllm:${name} ${type}\nvllm:${name}{${labels}} ${value}\n`
    )
    .join('');
  return counters + histogram.join('');
}

/**
 * @param {object} options
 * @param {Engine} options.engine
 * @param {{ prompt: Function, answer: Function }} options.tokenizer
 * @param {string} [options.model]
 * @param {number} [options.maxModelLen]
 */
export function createServer({
  engine,
  tokenizer,
  model = 'simulated-qwen3.6-35b-a3b',
  maxModelLen = 180_608
}) {
  const clock = createClock(engine);

  async function complete(body, res) {
    const [prompt, answer] = await Promise.all([
      tokenizer.prompt(body),
      tokenizer.answer(answerText())
    ]);
    const limit = body.max_completion_tokens ?? body.max_tokens ?? Infinity;
    const output = Math.min(answer.ids.length, limit);
    if (prompt.ids.length + output > maxModelLen) {
      throw new Error(`maximum context length is ${maxModelLen}, got ${prompt.ids.length} tokens`);
    }
    if (res.destroyed) return;
    const id = `chatcmpl-${crypto.randomUUID()}`;
    const base = {
      id,
      object: 'chat.completion.chunk',
      model,
      created: Math.floor(Date.now() / 1000)
    };
    const send = data => res.write(`data: ${JSON.stringify({ ...base, ...data })}\n\n`);
    const finish = output < answer.ids.length ? 'length' : 'stop';
    let sent = 0;
    let ended = false;
    const due = [];
    // One queue, so that the last word cannot leave after the end of the answer.
    const deliver = () => {
      while (due.length && due[0].at <= performance.now()) due.shift().run();
      if (due.length) setTimeout(deliver, Math.max(1, due[0].at - performance.now()));
    };
    const later = (at, run) => {
      due.push({ at, run });
      if (due.length === 1) setTimeout(deliver, Math.max(0, at - performance.now()));
    };

    const entry = engine.submit(
      {
        prompt: prompt.ids.length,
        output,
        key: prefixKeys([...prompt.ids, ...answer.ids]),
        onToken: at => {
          const content = answer.pieces[sent++];
          if (!body.stream || !content) return;
          const role = sent === 1 ? { role: 'assistant' } : {};
          later(at, () => send({ choices: [{ index: 0, delta: { ...role, content } }] }));
        },
        onEnd: (at, request) =>
          later(at, () => {
            ended = true;
            const usage = {
              prompt_tokens: request.prompt,
              completion_tokens: request.generated,
              total_tokens: request.prompt + request.generated,
              prompt_tokens_details: { cached_tokens: request.firstHit }
            };
            if (body.stream) {
              send({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
              if (body.stream_options?.include_usage) send({ choices: [], usage });
              res.end('data: [DONE]\n\n');
              return;
            }
            const message = { role: 'assistant', content: answer.pieces.slice(0, output).join('') };
            const choices = [{ index: 0, message, finish_reason: finish }];
            json(res, 200, { ...base, object: 'chat.completion', choices, usage });
          })
      },
      performance.now()
    );
    if (body.stream) res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.on('close', () => {
      if (!ended) engine.cancel(entry);
    });
    clock.wake();
  }

  function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  }

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && pathname === '/v1/models') {
      const data = [{ id: model, object: 'model', max_model_len: maxModelLen }];
      return json(res, 200, { object: 'list', data });
    }
    if (req.method === 'GET' && pathname === '/metrics') {
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
      return res.end(metricsText(engine, model));
    }
    if (req.method === 'GET' && pathname === '/health') return json(res, 200, {});
    if (req.method !== 'POST' || pathname !== '/v1/chat/completions') {
      return json(res, 404, { error: { message: 'not found', code: 404 } });
    }
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
      try {
        await complete(JSON.parse(Buffer.concat(chunks).toString('utf8')), res);
      } catch (error) {
        json(res, 400, { error: { message: error.message, type: 'BadRequestError', code: 400 } });
      }
    });
  });
  server.on('close', () => clock.stop());
  return server;
}

function main() {
  const option = (name, fallback) => {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : fallback;
  };
  const qwenDir = option('qwen', process.env.QWEN_DIR);
  if (!qwenDir) throw new Error('--qwen DIR is needed: the tokenizer files of the model');
  const card = option('card', 'today');
  const port = Number(option('port', 8100));
  const { params } = cardParams(card, option('set', ''));
  const tokenizer = createTokenizer({ python: option('python', 'python3'), qwenDir });
  const server = createServer({ engine: new Engine(params), tokenizer });
  server.listen(port, '127.0.0.1', () => {
    console.log(`simulated card "${card}" on http://127.0.0.1:${port}`);
  });
  const stop = () => {
    tokenizer.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
