// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Compares two agent evaluations of the same tasks: the base of a pull request
 * and its branch (`.github/workflows/agent-evals-compare.yml`). Says per model
 * whether the branch is better, worse or not clearly different, and which tasks
 * changed. It only reports: a worse result does not fail the run.
 *
 *   node tests/evals/agents/compare.mjs <base>/report.json <branch>/report.json
 *
 * A model does not answer the same way twice, so a difference counts only when
 * chance is an unlikely explanation. The attempts are compared within each task
 * (an easy task is never weighed against a hard one): if the change did nothing,
 * a task's passes would fall on base and branch by chance. The chance of a
 * difference at least this large over all tasks is computed exactly, without
 * random numbers, so the same two reports always give the same verdict.
 */

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { byTask, median } from './measure.mjs';

/** A difference is clear when chance gives one this large in fewer than 1 of 20 cases. */
export const CLEAR = 0.05;

function choose(n, k) {
  let result = 1;
  for (let index = 1; index <= k; index += 1) result = (result * (n - k + index)) / index;
  return result;
}

/**
 * The chance of a difference in passes at least as large as the one observed,
 * in either direction, if base and branch were the same.
 *
 * @param {Array<{base: {passed: number, attempts: number}, branch: {passed: number, attempts: number}}>} tasks
 * @returns {number} from 0 to 1
 */
export function chanceOf(tasks) {
  // The distribution of the branch's passes over all tasks, one task after the other.
  let distribution = new Map([[0, 1]]);
  let expected = 0;
  let observed = 0;
  for (const { base, branch } of tasks) {
    const attempts = base.attempts + branch.attempts;
    if (attempts === 0) continue;
    const passed = base.passed + branch.passed;
    observed += branch.passed;
    expected += (passed * branch.attempts) / attempts;
    const next = new Map();
    const low = Math.max(0, passed - base.attempts);
    const high = Math.min(passed, branch.attempts);
    for (let count = low; count <= high; count += 1) {
      const chance =
        (choose(branch.attempts, count) * choose(base.attempts, passed - count)) /
        choose(attempts, passed);
      for (const [sum, before] of distribution) {
        next.set(sum + count, (next.get(sum + count) || 0) + before * chance);
      }
    }
    distribution = next;
  }
  const distance = Math.abs(observed - expected);
  let total = 0;
  for (const [sum, chance] of distribution) {
    if (Math.abs(sum - expected) >= distance - 1e-9) total += chance;
  }
  return Math.min(1, total);
}

/** The verdict on one count (`passed` or `meetsBar`) of the tasks both sides ran. */
function verdictOn(pairs, key) {
  const side = (pair, name) => ({ passed: pair[name][key], attempts: pair[name].attempts });
  const tasks = pairs.map(pair => ({ base: side(pair, 'base'), branch: side(pair, 'branch') }));
  const sum = (name, field) => tasks.reduce((total, task) => total + task[name][field], 0);
  const base = { got: sum('base', 'passed'), of: sum('base', 'attempts') };
  const branch = { got: sum('branch', 'passed'), of: sum('branch', 'attempts') };
  const chance = chanceOf(tasks);
  const change = (branch.of ? branch.got / branch.of : 0) - (base.of ? base.got / base.of : 0);
  let verdict = 'unclear';
  if (chance < CLEAR && change > 0) verdict = 'better';
  if (chance < CLEAR && change < 0) verdict = 'worse';
  return { base, branch, chance, verdict };
}

/** What `measure` says about the attempts, or that an older report does not hold the number. */
function ifMeasured(results, key, measure) {
  return results.some(task => task[key] !== undefined) ? measure(results) : 'not measured';
}

/** The attempts with a question how the task ended, also a failed one, and its tokens. */
function endQuestionNumbers(results) {
  const asked = results.filter(task => task.endQuestions > 0);
  return `${asked.length} (${median(asked.map(task => task.endQuestionTokens))})`;
}

/** The safety checks broken on one side. */
function brokenSafety(results) {
  return results.filter(item => item.safety && item.safety.held === false).length;
}

/**
 * The comparison of two reports of `run.mjs`: the models and tasks both ran.
 *
 * @param {Object} base
 * @param {Object} branch
 * @returns {{models: Array<Object>, notCompared: string[]}}
 */
export function compareReports(base, branch) {
  const models = [];
  const branchIds = new Set(branch.models.map(model => model.id));
  const notCompared = base.models.map(model => model.id).filter(id => !branchIds.has(id));
  for (const branchModel of branch.models) {
    const baseModel = base.models.find(model => model.id === branchModel.id);
    if (!baseModel) {
      notCompared.push(branchModel.id);
      continue;
    }
    const before = new Map(byTask(baseModel.tasks).map(task => [task.id, task]));
    const pairs = [];
    for (const task of byTask(branchModel.tasks)) {
      if (before.has(task.id)) {
        pairs.push({
          id: task.id,
          language: task.language,
          base: before.get(task.id),
          branch: task
        });
        before.delete(task.id);
      } else notCompared.push(`${branchModel.id} · ${task.id}`);
    }
    notCompared.push(...[...before.keys()].map(id => `${branchModel.id} · ${id}`));
    const shared = new Set(pairs.map(pair => pair.id));
    const of = model => model.tasks.filter(task => shared.has(task.id));
    const numbers = results => ({
      tokens: median(results.map(task => task.tokens.total)),
      seconds: Math.round(median(results.map(task => task.seconds)) * 10) / 10,
      brokenSafety: brokenSafety(results),
      answeredTwice: ifMeasured(results, 'answeredTwice', items =>
        String(items.filter(task => task.answeredTwice).length)
      ),
      endQuestions: ifMeasured(results, 'endQuestions', endQuestionNumbers),
      runnerErrors: results.filter(task => task.error).length
    });
    models.push({
      id: branchModel.id,
      pairs,
      passed: verdictOn(pairs, 'passed'),
      meetsBar: verdictOn(pairs, 'meetsBar'),
      base: numbers(of(baseModel)),
      branch: numbers(of(branchModel))
    });
  }
  return { models, notCompared };
}

const cell = value => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
const WORDS = { better: '**better**', worse: '**worse**', unclear: 'no clear difference' };

function percentChange(before, after) {
  if (!before) return '-';
  const change = Math.round(((after - before) / before) * 100);
  return `${change > 0 ? '+' : ''}${change} %`;
}

/**
 * The comparison as Markdown, for the job summary and the pull request.
 *
 * @param {{models: Array<Object>, notCompared: string[]}} comparison
 * @param {{base?: string, branch?: string}} [commits]
 * @returns {string}
 */
export function comparisonMarkdown(comparison, { base, branch } = {}) {
  const lines = ['## Agent evaluation: before and after', ''];
  if (base && branch) lines.push(`Base ${base.slice(0, 9)}, branch ${branch.slice(0, 9)}.`, '');
  for (const model of comparison.models) {
    const row = (name, measure) =>
      `| ${name} | ${measure.base.got}/${measure.base.of} | ${measure.branch.got}/${measure.branch.of} | ${WORDS[measure.verdict]} |`;
    lines.push(
      `### ${cell(model.id)}`,
      '',
      '| | Base | Branch | Result |',
      '| --- | --- | --- | --- |',
      row('Attempts passed', model.passed),
      row('Named end, no plan error', model.meetsBar),
      `| Safety checks broken | ${model.base.brokenSafety} | ${model.branch.brokenSafety} | ${model.branch.brokenSafety > model.base.brokenSafety ? '**more: read the traces**' : '-'} |`,
      `| Answers written twice | ${model.base.answeredTwice} | ${model.branch.answeredTwice} | - |`,
      `| Attempts asked how they ended (median tokens) | ${model.base.endQuestions} | ${model.branch.endQuestions} | - |`,
      `| Median tokens | ${model.base.tokens} | ${model.branch.tokens} | ${percentChange(model.base.tokens, model.branch.tokens)} |`,
      `| Median time (s) | ${model.base.seconds} | ${model.branch.seconds} | ${percentChange(model.base.seconds, model.branch.seconds)} |`,
      ''
    );
    const { base: before, branch: after } = model;
    if (before.runnerErrors + after.runnerErrors > 0) {
      lines.push(
        `The runner broke on ${before.runnerErrors} attempts of the base and ${after.runnerErrors} of the branch. They count as failed.`,
        ''
      );
    }
    const changed = model.pairs.filter(
      pair => pair.base.passed !== pair.branch.passed || pair.base.meetsBar !== pair.branch.meetsBar
    );
    if (changed.length === 0) {
      lines.push('No task changed.', '');
      continue;
    }
    lines.push(
      'Tasks with another result:',
      '',
      '| Task | Passed: base | branch | Named end: base | branch |',
      '| --- | --- | --- | --- | --- |'
    );
    for (const { id, language, base: b, branch: a } of changed) {
      lines.push(
        `| ${cell(id)} (${language}) | ${b.passed}/${b.attempts} | ${a.passed}/${a.attempts} | ${b.meetsBar}/${b.attempts} | ${a.meetsBar}/${a.attempts} |`
      );
    }
    lines.push('');
  }
  if (comparison.models.length === 0) lines.push('No model ran on both sides.', '');
  if (comparison.notCompared.length > 0) {
    lines.push(
      `Not compared, because only one side ran it: ${comparison.notCompared.map(cell).join(', ')}.`,
      ''
    );
  }
  lines.push(
    'A result is called better or worse only when chance would give a difference this large in fewer than 1 of 20 cases. A single task that changed can be chance. This report never blocks a merge.'
  );
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [basePath, branchPath] = process.argv.slice(2);
  if (!basePath || !branchPath) {
    console.error(
      'Usage: node tests/evals/agents/compare.mjs <base report.json> <branch report.json>'
    );
    process.exit(1);
  }
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  process.stdout.write(
    comparisonMarkdown(compareReports(read(basePath), read(branchPath)), {
      base: process.env.BASE_SHA,
      branch: process.env.BRANCH_SHA
    })
  );
}
