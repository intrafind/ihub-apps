// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs the tasks of the harness comparison through one lane (a harness with a model)
 * and keeps everything: the input, each thought, tool call and result, the answer and
 * the files.
 *
 *   node tests/evals/harness/run.mjs --lane claude --harness claude --model claude-sonnet-5-6
 *   node tests/evals/harness/run.mjs --lane gemini --harness agy --model gemini-4-neon-medium
 *   node tests/evals/harness/run.mjs --lane ihub-full --harness ihub --base http://127.0.0.1:3512 \
 *     --app harness-assistant --model gemini-4-neon
 *
 * `--split dev|held|all` (default dev), `--tasks a,b` (kinds or ids), `--repeat n`, `--at-once n`,
 * `--out dir` (default `harness-report/`, git-ignored), `--minutes n` per task (default 15).
 * A task that already has a record without an error is skipped, so a stopped run goes on.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RUNNERS, promptOf } from './runners.mjs';
import { checkOutput, tasksOf } from './tasks.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};

const lane = option('lane');
const runner = RUNNERS[option('harness')];
if (!lane || !runner) {
  console.error('Needs --lane <name> and --harness claude|agy|ihub|bare');
  process.exit(1);
}
const out = path.resolve(option('out', 'harness-report'), lane);
const only = option('tasks')?.split(',');
const repeat = Number(option('repeat', 1));
const tasks = tasksOf(option('split', 'dev')).filter(
  task => !only || only.includes(task.id) || only.includes(task.kind)
);
const jobs = [];
for (let attempt = 1; attempt <= repeat; attempt += 1) {
  for (const task of tasks) jobs.push({ task, attempt });
}

/** What makes two records comparable: the product, its set-up and the same task. */
function configOf(task) {
  const setup = ['harness', 'model', 'app', 'file-app'].map(name => option(name)).filter(Boolean);
  const given = crypto.createHash('sha256').update(promptOf(task));
  for (const file of task.files) given.update(`\n${file.name}\n${file.content}`);
  return [...setup, given.digest('hex').slice(0, 12)].join(' ');
}

async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { task, attempt } = job;
    const name = `${task.id}.${attempt}`;
    const record = path.join(out, `${name}.json`);
    const config = configOf(task);
    if (fs.existsSync(record)) {
      const kept = JSON.parse(fs.readFileSync(record, 'utf8'));
      if (kept.config && kept.config !== config) {
        throw new Error(
          `${record} comes from "${kept.config}", not from "${config}". Use another --lane or --out.`
        );
      }
      if (!kept.error) continue;
    }
    const keepIn = path.join(out, 'files', name);
    fs.rmSync(keepIn, { recursive: true, force: true });
    const startedAt = new Date().toISOString();
    let result;
    try {
      result = await runner(task, {
        model: option('model'),
        base: option('base'),
        app: option('app'),
        fileApp: option('file-app'),
        timeoutMs: Number(option('minutes', 15)) * 60_000,
        keepIn
      });
    } catch (error) {
      result = { answer: '', files: [], steps: [], error: error.message, seconds: 0 };
    }
    const endedAt = new Date().toISOString();
    const checks = checkOutput(task, result);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(
      record,
      `${JSON.stringify({ task: task.id, kind: task.kind, split: task.split, lane, attempt, config, startedAt, endedAt, prompt: promptOf(task), ...result, checks }, null, 1)}\n`
    );
    const missed = checks.results.filter(check => !check.passed).map(check => check.name);
    console.log(
      `${lane} ${name}: ${checks.score === null ? 'no checks' : `${Math.round(checks.score * 100)} %`} in ${Math.round(result.seconds)} s` +
        `${result.error ? `, ERROR ${result.error.slice(0, 200)}` : ''}${missed.length > 0 ? `, missed: ${missed.join('; ')}` : ''}`
    );
  }
}

await Promise.all(Array.from({ length: Number(option('at-once', 1)) }, work));
