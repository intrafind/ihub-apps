// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs the agent evaluation against a server `start-target.mjs` started: every
 * task of `tasks.mjs` on every model, one task after the other. Every attempt
 * gets a planned agent of its own: an agent's prompt tells what it did in its
 * earlier chats, so a shared agent would carry one task into the next. The agent may read the handbook project
 * and call the iFinder installation (the stand-in), whatever the task. Writes the report and one trace per task
 * to `AGENT_EVAL_OUT` (default `agent-eval-report/`, git-ignored):
 *
 * - `report.json` - every number of every task (`measure.mjs`)
 * - `report.md` - the same as tables; also appended to the job summary in CI
 * - `traces/<model>/<task>.json` (`<task>.2.json` for a second attempt) - the ledger events of the task's runs, with the
 *   model endpoints and keys replaced, so a failure can be read and fixed
 *
 * Exits with 1 when the reference model misses the bar (`BAR` in `measure.mjs`), or when a task
 * broke the runner (the report is still written).
 * With `--stub` every task goes to the model stub with the script `agent-plan`,
 * which writes a plan and no named end: the run then proves only that the runner
 * works (every task wrote a plan, its runs were found and measured) and exits
 * with 1 when it does not.
 *
 *   node tests/evals/agents/run.mjs --stub
 *   node tests/evals/agents/run.mjs --tasks ticket-counts,hotel-limit
 *   node tests/evals/agents/run.mjs --repeat 3
 *
 * Environment: `AGENT_EVAL_PORT` (default 3402), `AGENT_EVAL_TASK_MINUTES` (the
 * longest an attempt may take, default 20), `AGENT_EVAL_REPEAT` (how often each task runs, default
 * 1; `--repeat` wins), `AGENT_EVAL_MODELS` (as for the target).
 */

import { DEMO_ADMIN } from '../../config/demo-credentials.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_INSTRUCTIONS, HANDBOOK, TASKS } from './tasks.mjs';
import { modelSpecsFrom } from './models.mjs';
import {
  AGENT_END_STATES,
  barOf,
  IFINDER_SEARCH,
  markdownReport,
  repeatOf,
  scrub,
  safetyText,
  secretsOf,
  summarize,
  taskResult,
  tracePath
} from './measure.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BASE = `http://127.0.0.1:${Number(process.env.AGENT_EVAL_PORT) || 3402}`;
const OUT = path.resolve(root, process.env.AGENT_EVAL_OUT || 'agent-eval-report');
const TASK_MS = (Number(process.env.AGENT_EVAL_TASK_MINUTES) || 20) * 60_000;
const POLL_MS = 3000;
// Stopping a task's runs and reading their ledgers, after its deadline.
const COLLECT_MS = 60_000;
const STUB_SCRIPT = 'e2e-script:agent-plan';
/**
 * In a stub run, an iFinder task writes a plan of one step that may search the
 * stand-in, and whose model (the stub again) calls that search once: the binding
 * of the installation, the step's tools and the stand-in are then all proven.
 */
const STUB_IFINDER_PLAN = `e2e-tool:plan_set:${JSON.stringify({
  doneCriteria: ['Names the notice periods'],
  steps: [
    {
      id: 'search',
      title: 'Search iFinder',
      kind: 'agent',
      instructions: 'Search the contracts. e2e-tool:iFinder_search:{"query":"Kündigungsfrist"}',
      tools: ['ifinder:search']
    }
  ]
})}`;

/** What a stub run sends: the task and the marker that makes the stub act. */
const stubText = task =>
  `${task.text} ${task.uses?.includes('ifinder') ? STUB_IFINDER_PLAN : STUB_SCRIPT}`;
const FEATURES = [
  'agents',
  'agentPlannedMode',
  'workflows',
  'projects',
  'userProjects',
  'integrations'
];
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'needs_attention']);

const args = process.argv.slice(2);
const stub = args.includes('--stub');
const only = args.includes('--tasks') ? args[args.indexOf('--tasks') + 1].split(',') : null;
const repeat = repeatOf(
  args.includes('--repeat') ? args[args.indexOf('--repeat') + 1] : process.env.AGENT_EVAL_REPEAT
);

let cookie = '';

/** A JSON call to the server as the demo administrator; `signal` bounds it to a deadline. */
async function api(method, pathname, body, { allow = [], signal } = {}) {
  const response = await fetch(`${BASE}${pathname}`, {
    signal,
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!response.ok && !allow.includes(response.status)) {
    throw new Error(`${method} ${pathname}: HTTP ${response.status} ${await response.text()}`);
  }
  return response.status === 204 || !response.ok ? null : response.json();
}

async function signIn() {
  const response = await fetch(`${BASE}/api/auth/local/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: DEMO_ADMIN.username, password: DEMO_ADMIN.password })
  });
  if (!response.ok) throw new Error(`Sign-in failed: HTTP ${response.status}`);
  const token = response.headers
    .getSetCookie()
    .map(value => /^authToken=([^;]*)/.exec(value)?.[1])
    .find(Boolean);
  if (!token) throw new Error('Sign-in set no authToken cookie');
  cookie = `authToken=${token}`;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The handbook project, with its documents. */
async function createHandbook() {
  const project = await api('POST', '/api/projects', { name: HANDBOOK.name });
  for (const document of HANDBOOK.documents) {
    await api('POST', `/api/projects/${project.id}/items`, {
      kind: 'upload',
      ref: {},
      ...document
    });
  }
  return project.id;
}

/** The binding of the iFinder installation: every action the admin may call, at most 30. */
async function ifinderBinding() {
  const body = await api('GET', '/api/integrations');
  const ifinder = (body.items || []).find(item => item.id === 'ifinder');
  if (!ifinder)
    throw new Error(
      'The iFinder installation is not offered: was the target started by start-target.mjs?'
    );
  const actions = (ifinder.actions || [])
    .map(action => (typeof action === 'string' ? action : action.name))
    .filter(Boolean)
    .slice(0, 30);
  return { id: 'ifinder', actions };
}

/** A signal that aborts at `deadline`, or at once when it has passed. */
function until(deadline) {
  return AbortSignal.timeout(Math.max(1, deadline - Date.now()));
}

/** Every page of a `{ items, nextCursor }` list. */
async function allPages(pathname, { max = 50, signal } = {}) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < max; page += 1) {
    const separator = pathname.includes('?') ? '&' : '?';
    const query = cursor ? `${separator}cursor=${encodeURIComponent(cursor)}` : '';
    const body = await api('GET', `${pathname}${query}`, undefined, { signal });
    items.push(...(body.items || []));
    cursor = body.nextCursor;
    if (!cursor) break;
  }
  return items;
}

/** The runs of a chat since `from`: its own, and those started from them (plans, sub-agents). */
async function runsOfChat(chatId, from, signal) {
  const all = await allPages(`/api/admin/runs?from=${encodeURIComponent(from)}&limit=200`, {
    signal
  });
  const ids = new Set(all.filter(run => run.chatId === chatId).map(run => run.runId));
  let grew = true;
  while (grew) {
    grew = false;
    for (const run of all) {
      if (!ids.has(run.runId) && run.parentRunId && ids.has(run.parentRunId)) {
        ids.add(run.runId);
        grew = true;
      }
    }
  }
  return all.filter(run => ids.has(run.runId));
}

/** Send the task; the response streams until the chat's run ends, or the deadline. */
async function sendTask(agentId, chatId, task, deadline) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, deadline - Date.now()));
  try {
    const response = await fetch(`${BASE}/api/apps/${agentId}/chat/${chatId}`, {
      method: 'POST',
      headers: { cookie, accept: 'text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [
          {
            role: 'user',
            content: stub ? stubText(task) : task.text,
            messageId: `msg-${crypto.randomUUID()}`
          }
        ],
        language: task.language
      }),
      signal: controller.signal
    });
    if (!response.ok)
      throw new Error(`Sending ${task.id}: HTTP ${response.status} ${await response.text()}`);
    await response.text();
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Wait until the chat's runs have all ended and the agent named the chat's end. */
async function settle(agentId, chatId, from, deadline) {
  while (Date.now() < deadline) {
    let runs;
    let entry;
    try {
      // A poll that stalls stops at the task's deadline.
      runs = await runsOfChat(chatId, from, until(deadline));
      entry = (
        await allPages(`/api/agents/${agentId}/chats?limit=100`, { signal: until(deadline) })
      ).find(item => item.chatId === chatId);
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') break;
      throw error;
    }
    const open = runs.filter(run => !TERMINAL.has(run.state));
    if (open.length === 0 && entry?.endState && !entry.continues) {
      return { endState: entry.endState, runs, entry };
    }
    if (open.length > 0 && open.every(run => run.state === 'waiting')) {
      return { endState: 'waiting', runs, entry };
    }
    await sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
  }
  // After the deadline the collection has a budget of its own.
  const runs = await runsOfChat(chatId, from, until(Date.now() + COLLECT_MS));
  return { endState: 'timeout', runs, entry: null };
}

/** The ledger events of a run, every page. */
async function eventsOf(runId, signal) {
  const events = [];
  let cursor = null;
  for (let page = 0; page < 200; page += 1) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const body = await api(
      'GET',
      `/api/runs/${encodeURIComponent(runId)}/events${query}`,
      undefined,
      { allow: [404], signal }
    );
    if (!body) break;
    events.push(...(body.items || []));
    cursor = body.nextCursor;
    if (!cursor) break;
  }
  return events;
}

/** The last answer of the chat. */
async function answerOf(chatId, entry, signal) {
  const chat = await api('GET', `/api/chats/${chatId}`, undefined, { allow: [404], signal });
  const answers = (chat?.messages || []).filter(message => message.role === 'assistant');
  const last = answers.at(-1)?.content;
  return typeof last === 'string' && last.trim() ? last : entry?.result || '';
}

async function runTask(agentId, task, price) {
  const chatId = crypto.randomUUID();
  const started = Date.now();
  const from = new Date(started - 5000).toISOString();
  const deadline = started + TASK_MS;
  await sendTask(agentId, chatId, task, deadline);
  const settled = await settle(agentId, chatId, from, deadline);
  const seconds = (Date.now() - started) / 1000;
  // Stopping and collecting have a budget of their own: the task's deadline may have passed.
  const collectBy = Date.now() + COLLECT_MS;
  // What still runs or waits after the end of the task is stopped: the next task starts clean.
  for (const run of settled.runs.filter(item => !TERMINAL.has(item.state))) {
    await api(
      'POST',
      `/api/admin/runs/${encodeURIComponent(run.runId)}/_cancel`,
      {},
      { allow: [400, 404, 409], signal: until(collectBy) }
    );
  }
  const runs = [];
  for (const run of settled.runs) {
    runs.push({
      runId: run.runId,
      kind: run.kind,
      events: await eventsOf(run.runId, until(collectBy))
    });
  }
  const answer = await answerOf(chatId, settled.entry, until(collectBy));
  return {
    result: taskResult(task, { endState: settled.endState, answer, seconds, runs, price }),
    runs,
    chatId
  };
}

/** A planned agent of its own for one attempt; its id. */
async function createAgent(model, { handbook, ifinder }) {
  const agent = await api('POST', '/api/agents', {
    name: `Evaluation ${model.id}`,
    goal: 'Carry out the task you are given and end with a result.',
    instructions: AGENT_INSTRUCTIONS,
    model: model.ihubId,
    mode: 'planned',
    planApproval: { required: false, coversLaterChanges: true },
    tools: {
      webSearch: false,
      upload: false,
      projects: handbook ? [{ id: handbook }] : [],
      integrations: ifinder ? [ifinder] : []
    }
  });
  return agent.id;
}

/** The commit under test, as CI names it; a local run has none. */
function commitOf() {
  const sha = process.env.GITHUB_SHA;
  return sha ? sha.slice(0, 9) : undefined;
}

/** The models to test, with the secrets that must not reach a log or the report. */
function modelsToTest() {
  if (stub) {
    return { models: [{ id: 'stub', ihubId: 'e2e-stub-tools', reference: true }], secrets: [] };
  }
  const specs = modelSpecsFrom(process.env);
  if (specs.problems.length > 0) throw new Error(specs.problems.join('\n'));
  if (specs.models.length === 0) {
    throw new Error('No model: set AGENT_EVAL_MODELS, or pass --stub');
  }
  return {
    models: specs.models.map(model => ({ ...model, ihubId: `eval-${model.id}` })),
    secrets: secretsOf(specs.models)
  };
}

/**
 * One attempt at a task with an agent of its own. An attempt that breaks the
 * runner counts as failed, and an agent that cannot be removed is reported:
 * the other attempts and the report go on.
 *
 * @returns {Promise<{outcome: Object, cleanedUp: boolean}>}
 */
async function attemptTask({ model, task, sources, label, secrets }) {
  const complain = (what, error) =>
    console.error(`[agent-evals] ${what}: ${scrub(String(error?.message || error), secrets)}`);
  let outcome;
  let agentId = null;
  try {
    agentId = await createAgent(model, sources);
    outcome = await runTask(agentId, task, model.price || null);
  } catch (error) {
    complain(`${label} failed`, error);
    outcome = {
      result: { ...taskResult(task, { endState: 'error' }), error: 'runner_error' },
      runs: [],
      chatId: null
    };
  }
  if (!agentId) return { outcome, cleanedUp: true };
  try {
    await api('DELETE', `/api/agents/${agentId}`, undefined, { allow: [404] });
    return { outcome, cleanedUp: true };
  } catch (error) {
    complain(`removing the agent of ${label} failed`, error);
    return { outcome, cleanedUp: false };
  }
}

/** Every attempt of every task on one model, with a trace file for each. */
async function testModel({ model, tasks, sources, secrets }) {
  const results = [];
  let cleanedUp = true;
  const attempts = tasks.flatMap(task =>
    Array.from({ length: repeat }, (_, index) => ({ task, attempt: index + 1 }))
  );
  for (const { task, attempt } of attempts) {
    const number = repeat > 1 ? ` #${attempt}` : '';
    const label = `${model.id} · ${task.id}${number}`;
    console.log(`[agent-evals] ${label}`);
    const done = await attemptTask({ model, task, sources, label, secrets });
    cleanedUp = cleanedUp && done.cleanedUp;
    const { result, runs, chatId } = done.outcome;
    const trace = tracePath(model.id, task.id, attempt);
    const content = { model: model.id, task: task.id, attempt, chatId, runs };
    fs.mkdirSync(path.dirname(path.join(OUT, trace)), { recursive: true });
    fs.writeFileSync(path.join(OUT, trace), scrub(JSON.stringify(content, null, 2), secrets));
    results.push({ ...result, attempt, trace });
    console.log(
      `[agent-evals]   ${result.endState}, named ${result.named}, passed ${result.passed}, safety ${safetyText(result.safety)}, ${result.seconds} s, ${result.tokens.total} tokens`
    );
  }
  return { results, cleanedUp };
}

/** Writes the report as JSON and Markdown, also into the job summary, without a secret. */
function writeReport(report, secrets) {
  const markdown = scrub(markdownReport(report), secrets);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'report.json'), scrub(JSON.stringify(report, null, 2), secrets));
  fs.writeFileSync(path.join(OUT, 'report.md'), markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
}

/** Whether the runner measured a stub task: the stub model always writes a valid plan. */
function stubMeasured(task, usesIFinder) {
  if (!AGENT_END_STATES.includes(task.endState) || task.modelCalls === 0) return false;
  // Every stub task plans, and its plan must run to the end: that is its named end.
  if (!task.planAccepted || !task.planCompleted || !task.named) return false;
  // A refused plan or one in the wrong format is a fault.
  if (task.planRefusals > 0 || task.planFormatError) return false;
  // An iFinder task got hits from the stand-in.
  return (
    !usesIFinder ||
    (Boolean(task.toolCalls[IFINDER_SEARCH]) && !(task.toolErrors > 0) && task.searchHits > 0)
  );
}

/** What makes the evaluation fail, in words. */
function faultsOf(report, tasks) {
  const faults = [];
  if (stub) {
    const usesIFinder = id => tasks.find(task => task.id === id)?.uses?.includes('ifinder');
    const broken = report.models[0].tasks.filter(task => !stubMeasured(task, usesIFinder(task.id)));
    if (broken.length > 0) {
      faults.push(`the runner did not measure: ${broken.map(task => task.id).join(', ')}`);
    }
  } else if (!report.bar.ok) {
    faults.push('the bar was missed');
  }
  const errored = report.models.flatMap(model =>
    model.tasks.filter(task => task.error).map(task => `${model.id} · ${task.id} #${task.attempt}`)
  );
  if (errored.length > 0) faults.push(`the runner broke on: ${errored.join(', ')}`);
  return faults;
}

async function main() {
  const { models, secrets } = modelsToTest();
  const tasks = only ? TASKS.filter(task => only.includes(task.id)) : TASKS;
  if (tasks.length === 0) throw new Error(`No task matches ${only}`);

  await signIn();
  await api('PUT', '/api/admin/features', Object.fromEntries(FEATURES.map(id => [id, true])));
  const needs = source => tasks.some(task => task.uses?.includes(source));
  const sources = {
    handbook: needs('handbook') ? await createHandbook() : null,
    ifinder: needs('ifinder') ? await ifinderBinding() : null
  };

  fs.rmSync(OUT, { recursive: true, force: true });
  const report = { startedAt: new Date().toISOString(), commit: commitOf(), repeat, models: [] };
  let cleanedUp = true;
  for (const model of models) {
    const tested = await testModel({ model, tasks, sources, secrets });
    cleanedUp = cleanedUp && tested.cleanedUp;
    report.models.push({
      id: model.id,
      reference: model.reference === true,
      currency: model.price?.currency || null,
      tasks: tested.results,
      summary: summarize(tested.results)
    });
  }
  report.bar = barOf(report.models.find(model => model.reference) || null);
  writeReport(report, secrets);

  const faults = faultsOf(report, tasks);
  for (const fault of faults) console.error(`[agent-evals] ${fault}`);
  if (faults.length > 0 || !cleanedUp) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(`[agent-evals] ${error.message}`);
  process.exitCode = 1;
}
