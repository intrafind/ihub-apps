#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Asks a model the same project questions with two versions of the prompt and stores both
 * answers for a later blind comparison. See README.md.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildProjects } from './data.mjs';
import { buildPairs, VERSIONS } from './prompts.mjs';

const HERE = import.meta.dirname;
const RESULTS = path.join(HERE, '../results/answer-quality');
const MAX_PARALLEL = 8;
const { values: args } = parseArgs({
  options: {
    url: { type: 'string' },
    model: { type: 'string' },
    out: { type: 'string', default: path.join(RESULTS, 'answers.jsonl') },
    cache: { type: 'string', default: path.join(RESULTS, 'data') },
    minutes: { type: 'string', default: '10' },
    parallel: { type: 'string', default: String(MAX_PARALLEL) },
    seed: { type: 'string', default: '23' },
    'dry-run': { type: 'boolean', default: false }
  }
});
if (!args.url && !args['dry-run']) {
  console.error('Usage: node collect.mjs --url http://server:8000/v1 [--model name] [--dry-run]');
  process.exit(2);
}
const url = (args.url || '').replace(/\/$/, '');
const headers = {
  'content-type': 'application/json',
  ...(process.env.LLM_API_KEY ? { authorization: `Bearer ${process.env.LLM_API_KEY}` } : {})
};

const pairs = await buildPairs(await buildProjects({ cacheDir: args.cache, seed: +args.seed }), {
  perProject: id => (id.startsWith('german') ? 75 : 23),
  seed: +args.seed
});
for (const version of Object.keys(VERSIONS)) {
  const prompts = pairs.map(pair => pair.prompts[version]);
  const tokens = prompts.reduce((sum, prompt) => sum + prompt.excerptTokens, 0) / pairs.length;
  const sent = prompts.filter(prompt => prompt.evidenceSent).length;
  console.log(
    `${version}: ${pairs.length} questions, the source of the answer is in ${sent} prompts, ` +
      `${Math.round(tokens)} excerpt tokens on average`
  );
}
if (args['dry-run']) process.exit(0);

async function modelName() {
  const response = await fetch(`${url}/models`, { headers, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`GET ${url}/models: HTTP ${response.status}`);
  return (await response.json()).data[0].id;
}

const model = args.model || (await modelName());
const promptHash = crypto.createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
fs.mkdirSync(path.dirname(args.out), { recursive: true });
const stored = fs.existsSync(args.out)
  ? fs.readFileSync(args.out, 'utf8').split('\n').filter(Boolean).map(JSON.parse)
  : [];
if (stored.some(row => row.promptHash !== promptHash || row.model !== model)) {
  throw new Error(`${args.out} holds answers of another model or other prompts: use --out`);
}
const done = new Set(stored.map(row => `${row.id} ${row.version}`));
// The versions of a question follow each other, first one, then the other in front,
// so the load on the server meets both alike.
const jobs = pairs
  .flatMap((pair, i) => {
    const versions = Object.keys(VERSIONS);
    return (i % 2 ? versions.reverse() : versions).map(version => ({ pair, version }));
  })
  .filter(({ pair, version }) => !done.has(`${pair.id} ${version}`));

const started = Date.now();
const deadline = started + Number(args.minutes) * 60000;
const parallel = Math.max(1, Math.min(MAX_PARALLEL, Number(args.parallel) || 1));
const failures = new Map();
let next = 0;
let answered = 0;
let failed = 0;

async function ask({ pair, version }) {
  const { prompts, ...question } = pair;
  const { messages, excerptTokens, evidenceSent } = prompts[version];
  const sentAt = Date.now();
  const response = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({
      model,
      messages,
      temperature: 0,
      seed: 1,
      max_tokens: 400,
      chat_template_kwargs: { enable_thinking: false }
    })
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 150)}`);
  }
  const { choices, usage } = await response.json();
  const row = {
    ...question,
    version,
    text: (choices[0].message.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(),
    finishReason: choices[0].finish_reason,
    usage,
    ms: Date.now() - sentAt,
    excerptTokens,
    evidenceSent,
    model,
    promptHash
  };
  fs.appendFileSync(args.out, `${JSON.stringify(row)}\n`);
  done.add(`${pair.id} ${version}`);
}

async function worker() {
  while (next < jobs.length && Date.now() < deadline && !(failed >= 10 && failed > answered)) {
    try {
      await ask(jobs[next++]);
      answered++;
      if (answered % 40 === 0) console.log(`${answered} of ${jobs.length} answers`);
    } catch (error) {
      failed++;
      const reason = error.cause?.code || error.message;
      failures.set(reason, (failures.get(reason) || 0) + 1);
    }
  }
}

console.log(`${model}: ${jobs.length} answers to collect, ${parallel} at a time`);
await Promise.all(Array.from({ length: parallel }, worker));
const complete = pairs.filter(pair =>
  Object.keys(VERSIONS).every(version => done.has(`${pair.id} ${version}`))
).length;
console.log(
  `${answered} answers and ${failed} failures in ${((Date.now() - started) / 60000).toFixed(1)} ` +
    `minutes. ${complete} of ${pairs.length} questions have both answers in ${args.out}`
);
for (const [reason, count] of failures) console.log(`  ${count} x ${reason}`);
if (complete < pairs.length) console.log('Run the same command again to collect the rest.');
process.exit(answered || !jobs.length ? 0 : 1);
