// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The results of several lanes side by side: what each task scored, what it cost in
 * seconds, tokens and tool calls. The checks run again on the kept answers, so a
 * better check needs no new run.
 *
 *   node tests/evals/harness/report.mjs [--out harness-report] [--split dev] [--lanes a,b]
 */

import fs from 'node:fs';
import path from 'node:path';
import { checkOutput, tasksOf } from './tasks.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const out = path.resolve(option('out', 'harness-report'));
const tasks = tasksOf(option('split', 'dev'));
const lanes =
  option('lanes')?.split(',') ||
  fs
    .readdirSync(out)
    // `verdicts` holds what the blind reader said (judge.mjs).
    .filter(name => name !== 'verdicts' && fs.statSync(path.join(out, name)).isDirectory());

/** The records of a lane by task id, one per attempt, with their checks run again. */
export function recordsOf(folder, list) {
  const records = new Map(list.map(task => [task.id, []]));
  if (!fs.existsSync(folder)) return records;
  for (const name of fs.readdirSync(folder).filter(file => file.endsWith('.json'))) {
    const record = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    const task = list.find(item => item.id === record.task);
    if (task) records.get(task.id).push({ ...record, checks: checkOutput(task, record) });
  }
  return records;
}

/** The mean of the numbers in a list; null when there is none (a task without checks). */
const mean = all => {
  const list = all.filter(value => value !== null);
  return list.length > 0 ? list.reduce((a, b) => a + b, 0) / list.length : null;
};
const percent = value => (value === null ? '–' : `${Math.round(value * 100)}`);

const results = new Map(lanes.map(lane => [lane, recordsOf(path.join(out, lane), tasks)]));

console.log(`| Task | ${lanes.join(' | ')} |\n| --- |${lanes.map(() => ' ---: |').join('')}`);
for (const task of tasks) {
  const cells = lanes.map(lane =>
    percent(
      mean(
        results
          .get(lane)
          .get(task.id)
          .map(r => r.checks.score)
      )
    )
  );
  console.log(`| ${task.kind} | ${cells.join(' | ')} |`);
}
// Averages over different tasks say nothing about the lanes.
const shared = tasks.filter(task => lanes.every(lane => results.get(lane).get(task.id).length > 0));
const summary = (title, pick, show) => {
  const cells = lanes.map(lane => {
    const perTask = shared.map(task => results.get(lane).get(task.id));
    const value = mean(perTask.map(list => mean(list.map(pick))));
    return value === null ? '–' : show(value);
  });
  console.log(`| **${title}** | ${cells.join(' | ')} |`);
};
summary('score', r => r.checks.score, percent);
summary(
  'everything right',
  r => (r.checks.score === null ? null : r.checks.score > 0.999 ? 1 : 0),
  percent
);
summary(
  'seconds',
  // No time was taken where the runner could not start.
  r => r.seconds || null,
  value => value.toFixed(1)
);
summary(
  'model calls',
  r => r.usage?.calls ?? null,
  value => value.toFixed(1)
);
summary(
  'tool calls',
  r => (r.seconds ? (r.steps || []).filter(step => step.kind === 'call').length : null),
  value => value.toFixed(1)
);
summary(
  'tokens in',
  r => (Number.isFinite(r.usage?.input) ? r.usage.input + (r.usage.cached || 0) : null),
  value => Math.round(value).toString()
);
summary(
  'tokens out',
  r => r.usage?.output ?? null,
  value => Math.round(value).toString()
);

console.log(`\nThe bold rows cover the ${shared.length} of ${tasks.length} tasks every lane has.`);
console.log('\nMissed:');
for (const lane of lanes) {
  for (const [id, list] of results.get(lane)) {
    for (const record of list) {
      const missed = record.checks.results.filter(check => !check.passed).map(check => check.name);
      if (missed.length > 0 || record.error) {
        console.log(
          `- ${lane} ${id}.${record.attempt}: ${record.error ? `[${record.error.slice(0, 160)}] ` : ''}${missed.join('; ')}`
        );
      }
    }
  }
}
