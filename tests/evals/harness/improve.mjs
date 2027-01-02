// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The improvement loop: finds out why tasks fail with a model, tries one change of an
 * instruction or a tool description, and keeps it only when the tasks go better with it.
 *
 *   node tests/evals/harness/improve.mjs --models models.json --model qwen3.6-35b \
 *     [--proposer <model id>] [--change change.json] [--rounds 1] [--repeat 3] \
 *     [--splits dev,practice-1] [--tasks a,b] [--keys-from contents] [--port 3513] \
 *     [--out harness-report/improve]
 *
 * One round:
 * 1. Every task runs `--repeat` times in a fresh iHub with the changes kept so far.
 * 2. The failed runs are grouped by what went wrong. The model `--proposer` (default: the
 *    tested model) sees the largest group that has not been tried and proposes one change.
 *    It sees only half of the tasks; the other half guards against a change that helps
 *    nothing but the examples. `--change` tries a change of your own in place of this.
 * 3. Every task runs again with the change. `decide` says whether it stays.
 *
 * In `--out`: `kept.json` (the changes that stayed, for `start-ihub.mjs --changes`),
 * `log.json` (every change that was tried, with its numbers) and `runs.jsonl` (every run
 * that was fully right, as the messages and tools the model got and what it answered: the
 * form a small model can be trained on). A stopped loop goes on where it stopped.
 * `--rounds 0` tries no change and only collects such runs.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { removeDisposableContents } from '../../config/e2e-fresh-contents.mjs';
import { jsonOf } from './lib.mjs';
import { APP_FILE, MAX_ADDED_CHARS, problemsOf, targetsOf } from './changes.mjs';
import { forgetSession, runBare } from './runners.mjs';
import { tasksOf } from './tasks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..');

/* ------------------------------------------------------------- what failed */

export const isRight = record => !record.error && record.checks.score > 0.999;
const callsOf = record => (record.steps || []).filter(step => step.kind === 'call');

/** What went wrong in a failed run, in words that are the same for the same cause. */
export function causeOf(record) {
  if (record.error) {
    return /timeout/i.test(record.error) ? 'ran out of time' : 'ended with an error';
  }
  if (!record.answer?.trim()) return 'gave no answer';
  const failed = (record.steps || []).filter(step => step.kind === 'result' && step.error === true);
  if (failed.length > 0) {
    const tools = failed.map(
      step => callsOf(record).find(call => call.callId === step.callId)?.tool || 'a tool'
    );
    return `got an error from ${[...new Set(tools)].sort().join(' and ')}`;
  }
  const used = callsOf(record).length > 0 ? 'with tools' : 'without using a tool';
  return `${record.kind}: wrong or incomplete ${used}`;
}

/** The failed runs by cause, the largest group first. */
export function groupsOf(records) {
  const groups = new Map();
  for (const record of records.filter(item => !isRight(item))) {
    const cause = causeOf(record);
    groups.set(cause, [...(groups.get(cause) || []), record]);
  }
  return [...groups]
    .map(([cause, list]) => ({ cause, records: list }))
    .sort((a, b) => b.records.length - a.records.length || a.cause.localeCompare(b.cause));
}

/** Every second task is shown to the proposer; the others only count in the decision. */
export const isShown = (id, ids) => [...ids].sort().indexOf(id) % 2 === 0;

/* ------------------------------------------------------------- the decision */

const byTask = records => {
  const tasks = new Map();
  for (const record of records) tasks.set(record.task, [...(tasks.get(record.task) || []), record]);
  return tasks;
};
const share = list => list.filter(isRight).length / list.length;
const points = list =>
  list.reduce((sum, record) => sum + (record.error ? 0 : record.checks.score), 0) / list.length;

/**
 * Whether a change stays. It must raise the number of runs that are fully right by at least
 * two, no task may lose more than one run, and the tasks the proposer did not see may not
 * get worse together. One run more or less is chance: an answer differs from run to run.
 */
export function decide(before, after) {
  const old = byTask(before);
  const now = byTask(after);
  const ids = [...old.keys()].filter(id => now.has(id));
  const rows = ids.map(id => {
    const runs = Math.min(old.get(id).length, now.get(id).length);
    return {
      task: id,
      shown: isShown(id, ids),
      before: share(old.get(id)),
      after: share(now.get(id)),
      runs,
      pointsBefore: points(old.get(id)),
      pointsAfter: points(now.get(id))
    };
  });
  const gained = rows.reduce((sum, row) => sum + (row.after - row.before) * row.runs, 0);
  const guarded = rows
    .filter(row => !row.shown)
    .reduce((sum, row) => sum + (row.after - row.before) * row.runs, 0);
  const lost = rows.filter(row => (row.before - row.after) * row.runs > 1.001);
  const reasons = [
    ...(gained < 1.999 ? [`only ${gained.toFixed(1)} more runs are fully right`] : []),
    ...lost.map(row => `${row.task} got worse`),
    ...(guarded < -0.001 ? ['the tasks that were not shown got worse'] : [])
  ];
  return { keep: reasons.length === 0, gained, guarded, reasons, rows };
}

/* ------------------------------------------------------------- the proposal */

const cut = (text, length) => {
  const all = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  return all.length > length ? `${all.slice(0, length / 2)}\n[…]\n${all.slice(-length / 2)}` : all;
};

/** One failed run for the proposer: the task, the steps, the answer and what was missing. */
function told(record) {
  const steps = (record.steps || []).map(step => {
    if (step.kind === 'call') return `CALL ${step.tool} ${cut(step.args, 600)}`;
    if (step.kind === 'result')
      return `RESULT${step.error ? ' (ERROR)' : ''} ${cut(step.text, 600)}`;
    return `${step.kind.toUpperCase()} ${cut(step.text, 600)}`;
  });
  const missed = record.checks.results.filter(check => !check.passed).map(check => check.name);
  return [
    `### Task\n${cut(record.prompt, 2000)}`,
    `### What it did\n${cut(steps.join('\n'), 5000)}`,
    `### Its answer\n${cut(record.answer, 2500)}`,
    `### What was wrong\n${[record.error && cut(record.error, 400), ...missed].filter(Boolean).join('; ')}`
  ].join('\n\n');
}

/** The question to the proposer for one group of failed runs. */
export function proposalPrompt(group, targets, tried) {
  const used = new Set(group.records.flatMap(record => callsOf(record).map(call => call.tool)));
  const list = [...targets].filter(([target]) => {
    if (target.startsWith(APP_FILE)) return true;
    const tool = /^tools\/(.+)\.json#/.exec(target)[1];
    return [...used].some(
      id => id === tool || id.startsWith(`${tool}_`) || id.startsWith(`${tool}.`)
    );
  });
  return [
    'You improve an AI assistant for office work. You cannot change the model, only its instructions and the descriptions of its tools.',
    `Below are runs of the same kind of failure: ${group.cause}.`,
    ...group.records.slice(0, 3).map((record, i) => `## Failed run ${i + 1}\n\n${told(record)}`),
    `## The texts you may change\n\n${list.map(([target, text]) => `<text target="${target}">\n${text}\n</text>`).join('\n\n')}`,
    ...(tried.length > 0
      ? [
          `## Already tried, did not help\n\n${tried.map(change => `- ${change.reason}`).join('\n')}`
        ]
      : []),
    [
      '## Your task',
      'Find the cause of these failures in what the assistant did, then propose ONE small change that prevents it.',
      '- State a general way of working that helps with every task of this kind. Never mention these tasks, their files, names or numbers.',
      `- Change as little as possible and add at most ${MAX_ADDED_CHARS / 2} characters. Prefer making a sentence clearer over adding one.`,
      '- Where a text exists in "en" and "de", change both in the same way.',
      '- "old" is copied exactly from the text and replaced by "new". An empty "old" appends "new" to the text.',
      'Answer with JSON only:',
      '{"cause": "why the runs failed", "reason": "what the change does and why it helps", "edits": [{"target": "…", "old": "…", "new": "…"}]}'
    ].join('\n')
  ].join('\n\n');
}

/* --------------------------------------------------------- runs to train on */

const asText = content =>
  typeof content === 'string' ? content : (content || []).map(part => part?.text || '').join('');

/**
 * The messages with the reasoning of the run in them, one thought per model call. A model
 * trained on answers without it learns to answer without thinking. Null when the two do not
 * fit together, as after a call without a thought.
 */
export function withReasoning(messages, steps) {
  const thoughts = (steps || []).filter(step => step.kind === 'thought').map(step => step.text);
  const spoken = messages.filter(message => message.role === 'assistant').length;
  // Earlier turns of a chat are not part of a run: a task is one question.
  if (!thoughts.length || thoughts.length !== spoken) return null;
  let next = 0;
  return messages.map(message =>
    message.role === 'assistant' ? { ...message, reasoning_content: thoughts[next++] } : message
  );
}

/**
 * A run as an example to train on: the last request of its chat holds every message before
 * the answer, with the tool calls and their results. Null when no request fits, or when the
 * provider does not take messages in OpenAI's form.
 */
export function exampleOf(record, dumps) {
  // Only while it ran: the next run may have the same words.
  const from = Date.parse(record.startedAt);
  const to = Date.parse(record.endedAt);
  const requests = dumps
    .filter(dump => dump.at >= from && dump.at <= to && Array.isArray(dump.body?.messages))
    .filter(({ body }) =>
      body.messages.some(
        message => message.role === 'user' && asText(message.content).includes(record.prompt)
      )
    )
    .sort((a, b) => a.body.messages.length - b.body.messages.length || a.at - b.at);
  const request = requests.at(-1);
  if (!request) return null;
  // The same messages twice: the first answer was thrown away (its reasoning had used up the
  // output limit), so its thought does not belong to the answer that was kept.
  const sent = requests.map(({ body }) => JSON.stringify(body.messages));
  const steps = new Set(sent).size === sent.length ? record.steps : [];
  const messages = [...request.body.messages, { role: 'assistant', content: record.answer }];
  return {
    task: record.task,
    attempt: record.attempt,
    startedAt: record.startedAt,
    model: record.model,
    tools: request.body.tools || [],
    // `reasoning` says whether the thoughts are in the messages.
    reasoning: withReasoning(messages, steps) !== null,
    messages: withReasoning(messages, steps) ?? messages
  };
}

function dumpsOf(contents) {
  const folder = path.join(contents, 'data', 'debug', 'llm-request');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).flatMap(name => {
    const dump = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    const body =
      typeof dump.request.body === 'string' ? JSON.parse(dump.request.body) : dump.request.body;
    return [{ at: Date.parse(dump.timestamp), body }];
  });
}

/* ---------------------------------------------------------------- the loop */

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : fallback;
  };
  const model = option('model');
  const models = option('models');
  if (!model || !models) throw new Error('Needs --models <file> and --model <id>');
  const proposer = option('proposer', model);
  const own = option('change') ? JSON.parse(fs.readFileSync(option('change'), 'utf8')) : null;
  const rounds = own ? 1 : Number(option('rounds', 1));
  const repeat = Number(option('repeat', 3));
  const port = option('port', '3513');
  const base = `http://127.0.0.1:${port}`;
  const splits = option('splits', 'dev').split(',');
  if (splits.includes('held') || splits.includes('all')) {
    throw new Error('The held tasks are for the final check, not for the loop.');
  }
  const out = path.resolve(option('out', 'harness-report/improve'));
  const contentsName = 'contents-e2e-harness-improve';
  const contents = path.join(root, contentsName);
  const tasks = splits.flatMap(split => tasksOf(split));
  fs.mkdirSync(out, { recursive: true });
  const keep = (name, value) =>
    fs.writeFileSync(path.join(out, name), `${JSON.stringify(value, null, 1)}\n`);
  const kept = name => {
    const file = path.join(out, name);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  };

  /** Starts an iHub with these changes, gives it to `use` and stops it. */
  async function withIhub(changes, use) {
    keep('in-use.json', changes);
    forgetSession(base);
    const keys = option('keys-from');
    const server = spawn(
      process.execPath,
      [
        ...[path.join(here, 'start-ihub.mjs'), '--setup', 'full', '--port', port],
        ...['--models', path.resolve(models), '--contents', contentsName],
        ...['--changes', path.join(out, 'in-use.json')],
        ...(keys ? ['--keys-from', path.resolve(keys)] : [])
      ],
      { stdio: ['ignore', fs.openSync(path.join(out, 'server.log'), 'a'), 'inherit'] }
    );
    let ended = false;
    const end = new Promise(resolve =>
      server.on('exit', () => {
        ended = true;
        resolve();
      })
    );
    try {
      for (let tries = 0; ; tries += 1) {
        const ready = await fetch(`${base}/api/health`).then(
          response => response.ok,
          () => false
        );
        if (ended) throw new Error(`iHub did not start, see ${path.join(out, 'server.log')}`);
        if (ready) break;
        if (tries > 90) throw new Error('iHub was not ready after three minutes');
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      return await use();
    } finally {
      server.kill('SIGTERM');
      await end;
    }
  }

  /** Runs every task in a started iHub; its records, and the good runs added to `runs.jsonl`. */
  async function runAll(lane) {
    await runTasks(lane);
    // A run with an error gets one more try: a busy provider says nothing about the change.
    if (recordsIn(lane).some(record => record.error)) await runTasks(lane);
    saveExamples(lane);
    return recordsIn(lane);
  }

  /** Adds the good runs of a lane to `runs.jsonl`, each once, while iHub's request files exist. */
  function saveExamples(lane) {
    const file = path.join(out, 'runs.jsonl');
    const keyOf = run => `${run.task}.${run.attempt}.${run.startedAt}`;
    const saved = new Set(
      fs.existsSync(file)
        ? fs
            .readFileSync(file, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(line => keyOf(JSON.parse(line)))
        : []
    );
    const dumps = dumpsOf(contents);
    const examples = recordsIn(lane)
      .filter(record => isRight(record) && !saved.has(keyOf(record)))
      .map(record => exampleOf(record, dumps))
      .filter(Boolean)
      .map(example => `${JSON.stringify({ lane, ...example })}\n`);
    fs.appendFileSync(file, examples.join(''));
  }
  async function runTasks(lane) {
    for (const split of splits) {
      const child = spawn(
        process.execPath,
        [
          ...[path.join(here, 'run.mjs'), '--lane', lane, '--harness', 'ihub', '--base', base],
          ...['--app', 'harness-assistant', '--model', model, '--split', split],
          ...['--repeat', String(repeat), '--out', out],
          ...(option('tasks') ? ['--tasks', option('tasks')] : []),
          ...(option('minutes') ? ['--minutes', option('minutes')] : [])
        ],
        { stdio: 'inherit' }
      );
      const code = await new Promise(resolve => child.on('exit', resolve));
      if (code !== 0) throw new Error(`run.mjs ended with ${code}`);
    }
  }
  const recordsIn = lane =>
    fs
      .readdirSync(path.join(out, lane))
      .filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(fs.readFileSync(path.join(out, lane, name), 'utf8')));

  /** Asks for a change until one can be tried; null after three answers that cannot. */
  async function propose(group, targets, tried) {
    let prompt = proposalPrompt(group, targets, tried);
    for (let tries = 0; tries < 3; tries += 1) {
      const { answer, error } = await runBare(
        { prompt, files: [] },
        { base, model: proposer, timeoutMs: 600_000 }
      );
      if (error) throw new Error(`The proposer failed: ${error}`);
      const change = jsonOf(answer);
      const problems = problemsOf(change, targets, tasks);
      if (problems.length === 0) return change;
      console.log(`The proposal cannot be tried: ${problems.join(' ')}`);
      prompt = `${proposalPrompt(group, targets, tried)}\n\nYour last answer could not be used:\n- ${problems.join('\n- ')}`;
    }
    return null;
  }

  // A start of iHub deletes the request files of a loop that was stopped: save its good runs first.
  for (const entry of fs.readdirSync(out, { withFileTypes: true })) {
    if (entry.isDirectory()) saveExamples(entry.name);
  }

  // Without a round the good runs are all that is wanted: examples to train on.
  if (rounds === 0) {
    const stayed = kept('kept.json');
    // Runs with other instructions are other runs.
    const lane = stayed.length
      ? `collected-${crypto.createHash('sha256').update(JSON.stringify(stayed)).digest('hex').slice(0, 8)}`
      : 'collected';
    const records = await withIhub(stayed, () => runAll(lane));
    console.log(`${records.filter(isRight).length} of ${records.length} runs are fully right.`);
    removeDisposableContents(root, contentsName);
    return;
  }

  for (let round = 1; round <= rounds; round += 1) {
    const log = kept('log.json');
    // The log is written first, so it holds a change that a stop kept out of `kept.json`.
    const stayed = log.filter(entry => entry.kept).map(entry => entry.change);
    keep('kept.json', stayed);
    const number = log.length + 1;
    const lane = `with-${stayed.length}-changes`;
    console.log(`\nRound ${number}: every task with ${stayed.length} kept changes`);
    // A loop that was stopped while it tried a change goes on with that change.
    const pending = `round-${number}.json`;
    const started = fs.existsSync(path.join(out, pending)) ? kept(pending) : null;
    const first = await withIhub(stayed, async () => {
      const before = await runAll(lane);
      const broken = before.filter(record => record.error);
      if (broken.length > before.length / 2) {
        throw new Error(`Most runs ended with an error, check the set-up: ${broken[0].error}`);
      }
      const targets = targetsOf(contents);
      if (started) return { before, ...started };
      if (own) {
        const problems = problemsOf(own, targets, tasks);
        if (problems.length > 0) throw new Error(problems.join(' '));
        return { before, change: own, cause: 'a change of your own' };
      }
      const ids = [...new Set(before.map(record => record.task))];
      const tried = log.filter(entry => entry.kept === false);
      // A cause that was tried twice without success waits until the others had their turn.
      const turns = cause => Math.floor(tried.filter(entry => entry.cause === cause).length / 2);
      const [group] = groupsOf(before.filter(record => isShown(record.task, ids))).sort(
        (a, b) => turns(a.cause) - turns(b.cause)
      );
      if (!group) return { before };
      console.log(`Looking at: ${group.cause} (${group.records.length} runs)`);
      const change = await propose(
        group,
        targets,
        tried.filter(entry => entry.cause === group.cause && entry.change).map(e => e.change)
      );
      return { before, change, cause: group.cause };
    });
    if (!first.cause) {
      console.log('No shown task fails: nothing to improve here.');
      break;
    }
    if (!first.change) {
      keep('log.json', [...log, { round: number, cause: first.cause, change: null, kept: false }]);
      continue;
    }
    keep(pending, { cause: first.cause, change: first.change });
    console.log(`Trying: ${first.change.reason}`);
    const after = await withIhub([...stayed, first.change], () => runAll(`try-${number}`));
    const decision = decide(first.before, after);
    keep('log.json', [
      ...log,
      {
        round: number,
        cause: first.cause,
        change: first.change,
        kept: decision.keep,
        ...decision
      }
    ]);
    for (const row of decision.rows.filter(item => item.before !== item.after)) {
      console.log(
        `  ${row.task}: ${Math.round(row.before * 100)} -> ${Math.round(row.after * 100)} %${row.shown ? '' : ' (not shown)'}`
      );
    }
    if (decision.keep) {
      keep('kept.json', [...stayed, first.change]);
      // The next round starts from these runs: they are the state with the change.
      fs.renameSync(
        path.join(out, `try-${number}`),
        path.join(out, `with-${stayed.length + 1}-changes`)
      );
      console.log(`Kept: ${decision.gained.toFixed(0)} more runs are fully right.`);
    } else {
      console.log(`Not kept: ${decision.reasons.join('; ')}.`);
    }
  }
  // The folder holds the provider keys and every request: it goes when the loop is done.
  removeDisposableContents(root, contentsName);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
