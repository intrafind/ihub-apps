// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Work until done (feature `goalRuns`, slice G "G1"): after each answer a
 * check decides whether the agent goes on. Not met: the reason goes to the
 * agent and the run goes on with its answer kept; met: the answer stands;
 * impossible: the run ends blocked. Without progress, with the checks used up
 * or with a failed check the run ends needing attention. Driven through the
 * real agent loop and model client with a scripted provider; the checks are
 * scripted functions, and their own model call is tested on its own.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentLoop } from '../../services/loop/AgentLoop.js';
import {
  DEFAULT_DONE_WHEN,
  GOAL_CHECK_INSTRUCTIONS,
  goalCheckMessages,
  goalOf,
  goalSeam,
  parseVerdict,
  restoreGoalEnd,
  runGoalCheck,
  transcriptText
} from '../../services/agents/goalCheck.js';
import { peekRunEnd, resetRunEnds } from '../../services/agents/agentRunEnd.js';
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { goalCheckedData } from '../../services/loop/contracts/sseV2.js';
import {
  makeClient,
  sseResponse,
  textResponse,
  MODELS,
  captureRunLog
} from '../loop/helpers/llmFixtures.js';
import { projectLedgerEvent } from '../../services/loop/RunStream.js';

const model = { ...MODELS.openai, contextWindow: 200_000 };
const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };

function textTurn(content) {
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage },
    '[DONE]'
  ];
}

function toolTurn(id, query, name = 'webSearch') {
  return [
    {
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id,
                type: 'function',
                function: {
                  name,
                  arguments: JSON.stringify(name === 'webSearch' ? { query } : query)
                }
              }
            ]
          },
          finish_reason: null
        }
      ]
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage },
    '[DONE]'
  ];
}

const searchTool = {
  id: 'webSearch',
  name: 'webSearch',
  description: 'search',
  parameters: { type: 'object', properties: { query: { type: 'string' } } }
};

function makeLoop(turns, { runLog } = {}) {
  const steps = [...turns];
  const requests = [];
  const { client } = makeClient({
    maxRetries: 0,
    transport: async request => {
      requests.push(JSON.parse(JSON.stringify(request.body)));
      const next = steps.shift();
      if (!next) throw new Error('script exhausted');
      return typeof next === 'function' ? next() : sseResponse(next);
    }
  });
  const loop = new AgentLoop({
    llmClient: client,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    ...(runLog ? { runLog } : {})
  });
  return { loop, requests };
}

/** A stream that keeps what it is told. */
function stream() {
  const frames = [];
  return { frames, emit: (type, data) => frames.push({ type, data }) };
}

const GOAL = { text: 'List the three largest suppliers with a source each.', doneWhen: null };

let runCounter = 0;
function run(loop, seam, extra = {}) {
  runCounter += 1;
  const out = stream();
  const runId = `run-goal-${runCounter}`;
  return loop
    .run({
      runId,
      model,
      messages: [
        { role: 'system', content: 'You are an agent.' },
        { role: 'user', content: GOAL.text }
      ],
      tools: [searchTool],
      seams: [seam],
      meta: { stream: out },
      executeTool: async (_call, { args }) => `results for ${args.query}`,
      ...extra
    })
    .then(result => ({ result, frames: out.frames, runId }));
}

/** A check that answers the verdicts in order, and the messages it read. */
function scripted(verdicts) {
  const seen = [];
  const answers = [...verdicts];
  return {
    seen,
    check: async messages => {
      seen.push(messages);
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next;
    }
  };
}

test.beforeEach(() => resetRunEnds());

test('not met sends the reason to the agent and keeps its answer; met ends the loop', async () => {
  const { loop, requests } = makeLoop([
    toolTurn('c1', 'suppliers'),
    textTurn('Supplier A is the largest.'),
    toolTurn('c2', 'supplier b and c'),
    textTurn(' Then B and C, with sources.')
  ]);
  const { check, seen } = scripted([
    { verdict: 'not_met', reason: 'Only one supplier is named.' },
    { verdict: 'met', reason: 'Three suppliers with sources.' }
  ]);
  const seam = goalSeam({ check });
  const { result, frames, runId } = await run(loop, seam);

  assert.equal(result.status, 'completed');
  // The answer of the first turn is kept, the second follows it.
  assert.equal(result.content, 'Supplier A is the largest.\n\n Then B and C, with sources.');
  // The separator is streamed too, so the chat shows what is stored.
  assert.ok(
    frames.some(f => f.type === SSE_V2_EVENTS.STEP_DELTA && f.data.content === '\n\n'),
    'separator streamed'
  );
  assert.equal(seen.length, 2, 'one check per answer');
  // The check reads the answer it judges.
  assert.equal(seen[0].at(-1).content, 'Supplier A is the largest.');
  // The third model call carries the reason as guidance.
  const guidance = requests[2].messages.at(-1);
  assert.equal(guidance.role, 'user');
  assert.match(guidance.content, /Goal check: the goal is not met yet\. Only one supplier/);
  // Two rows, each a running and a completed frame, all of the contract's shape.
  const goalFrames = frames.filter(f => f.type === SSE_V2_EVENTS.GOAL_CHECKED);
  assert.deepEqual(
    goalFrames.map(f => [f.data.check, f.data.status, f.data.outcome ?? null]),
    [
      [1, 'running', null],
      [1, 'completed', 'continue'],
      [2, 'running', null],
      [2, 'completed', 'met']
    ]
  );
  for (const frame of goalFrames) goalCheckedData.parse(frame.data);
  assert.equal(seam.state().outcome, 'met');
  assert.equal(peekRunEnd(runId), null, 'a met goal leaves the end to the agent');
});

test('impossible ends the run blocked at once, with the reason', async () => {
  const { loop } = makeLoop([textTurn('I have no access to the supplier system.')]);
  const { check } = scripted([
    { verdict: 'impossible', reason: 'The agent has no access to the supplier system.' }
  ]);
  const seam = goalSeam({ check });
  const { result, runId } = await run(loop, seam);
  assert.equal(result.status, 'completed');
  const end = peekRunEnd(runId);
  assert.equal(end.endState, 'blocked');
  assert.equal(end.reason, 'goal_impossible');
  assert.equal(end.result, 'The agent has no access to the supplier system.');
  assert.ok(end.action);
});

test('answers without a tool call after a check stop the loop as no progress', async () => {
  const { loop } = makeLoop([
    textTurn('Working on it.'),
    textTurn(' Still working.'),
    textTurn(' Almost.')
  ]);
  const { check, seen } = scripted([
    { verdict: 'not_met', reason: 'Nothing found yet.' },
    { verdict: 'not_met', reason: 'Nothing found yet.' }
  ]);
  const seam = goalSeam({ check });
  const { frames, runId } = await run(loop, seam);
  // The first answer is checked, the second (no tool call) too, the third stops.
  assert.equal(seen.length, 2);
  const end = peekRunEnd(runId);
  assert.equal(end.endState, 'needs_attention');
  assert.equal(end.reason, 'no_progress');
  const last = frames.filter(f => f.type === SSE_V2_EVENTS.GOAL_CHECKED).at(-1);
  assert.equal(last.data.outcome, 'no_progress');
});

test('an update of the to-do list alone does not keep an idle run going', async () => {
  const { loop } = makeLoop([
    textTurn('Working on it.'),
    toolTurn('t1', { items: [{ text: 'Find suppliers', status: 'in_progress' }] }, 'todo_write'),
    textTurn(' Still working.'),
    textTurn(' Almost.')
  ]);
  const { check, seen } = scripted([
    { verdict: 'not_met', reason: 'Nothing found yet.' },
    { verdict: 'not_met', reason: 'Nothing found yet.' }
  ]);
  const seam = goalSeam({ check });
  const todoTool = { id: 'todo_write', name: 'todo_write', description: 'list', parameters: {} };
  const { runId } = await run(loop, seam, {
    tools: [searchTool, todoTool],
    executeTool: async () => 'Saved.'
  });
  assert.equal(seen.length, 2);
  assert.equal(peekRunEnd(runId).reason, 'no_progress');
});

test('the checks run out: needs attention, with what is still open', async () => {
  const { loop } = makeLoop([
    toolTurn('c1', 'a'),
    textTurn('A.'),
    toolTurn('c2', 'b'),
    textTurn(' B.')
  ]);
  const { check } = scripted([
    { verdict: 'not_met', reason: 'C is missing.' },
    { verdict: 'not_met', reason: 'C is still missing.' }
  ]);
  const seam = goalSeam({ check, maxChecks: 2 });
  const { runId } = await run(loop, seam);
  const end = peekRunEnd(runId);
  assert.equal(end.endState, 'needs_attention');
  assert.equal(end.reason, 'goal_not_met');
  assert.deepEqual(end.open, ['C is still missing.']);
});

test('a check that fails ends needing attention; a stopped run does not count as failed', async () => {
  const { loop } = makeLoop([textTurn('Done.')]);
  const { check } = scripted([new Error('provider down')]);
  const seam = goalSeam({ check });
  const { runId } = await run(loop, seam);
  const end = peekRunEnd(runId);
  assert.equal(end.reason, 'goal_check_failed');
  assert.equal(seam.state().outcome, 'failed');
});

test('an agent that hands back with finish_run is not checked', async () => {
  const { loop } = makeLoop([textTurn('I need your decision.')]);
  const { check, seen } = scripted([]);
  const seam = goalSeam({ check });
  const { rememberRunEnd } = await import('../../services/agents/agentRunEnd.js');
  const runId = `run-goal-${runCounter + 1}`;
  rememberRunEnd(runId, {
    endState: 'needs_attention',
    result: 'Two suppliers tie.',
    open: [],
    reason: 'needs_decision',
    action: 'Pick one.'
  });
  await run(loop, seam);
  assert.equal(seen.length, 0);
  assert.equal(seam.state().outcome, 'handed_back');
  assert.equal(peekRunEnd(runId).reason, 'needs_decision', 'the agent’s end stands');
});

test('the check reads the goal, the condition and the conversation as data', () => {
  const messages = goalCheckMessages(GOAL, [
    { role: 'system', content: 'secret system prompt' },
    { role: 'user', content: 'List suppliers.' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ function: { name: 'webSearch', arguments: '{"query":"x"}' } }]
    },
    { role: 'tool', content: 'r'.repeat(5000) },
    { role: 'assistant', content: 'A, B and C.' }
  ]);
  assert.equal(messages[0].content, GOAL_CHECK_INSTRUCTIONS);
  const body = messages[1].content;
  assert.match(body, /<goal>\nList the three largest suppliers/);
  assert.match(body, new RegExp(`<done_when>\\n${DEFAULT_DONE_WHEN.slice(0, 20)}`));
  assert.match(body, /\[tool call\] webSearch \{"query":"x"\}/);
  assert.match(body, /\[agent\] A, B and C\./);
  assert.doesNotMatch(body, /secret system prompt/, 'the system prompt is not shown');
  assert.ok(!body.includes('r'.repeat(2500)), 'a tool result is cut short');
  // The newest part is kept when the conversation is long.
  const long = transcriptText(
    [
      { role: 'user', content: 'old '.repeat(100) },
      { role: 'assistant', content: 'newest' }
    ],
    50
  );
  assert.ok(long.endsWith('[agent] newest'));
  assert.ok(long.length <= 51);
});

test('verdicts are read strictly', () => {
  assert.deepEqual(parseVerdict('{"verdict":"met","reason":"ok"}'), {
    verdict: 'met',
    reason: 'ok'
  });
  assert.deepEqual(parseVerdict('```json\n{"verdict":"not_met","reason":"x"}\n```'), {
    verdict: 'not_met',
    reason: 'x'
  });
  assert.equal(parseVerdict('{"verdict":"maybe","reason":"x"}'), null);
  assert.equal(parseVerdict('no json'), null);
});

test('a goal needs text; the condition is optional', () => {
  assert.equal(goalOf({ text: '   ' }), null);
  assert.deepEqual(goalOf({ text: ' Do it ', doneWhen: '' }), { text: 'Do it', doneWhen: null });
  assert.deepEqual(goalOf({ text: 'Do it', doneWhen: 'tests pass' }), {
    text: 'Do it',
    doneWhen: 'tests pass'
  });
});

test('the check is one model call without tools, as the run’s user, with retries', async () => {
  const calls = [];
  const llm = {
    complete: async params => {
      calls.push(params);
      return { content: '{"verdict":"not_met","reason":"Two are missing."}' };
    }
  };
  const user = { id: 'user-ada' };
  const verdict = await runGoalCheck({
    goal: GOAL,
    messages: [{ role: 'assistant', content: 'A.' }],
    model,
    user,
    llm,
    chatId: 'chat-1',
    appId: 'agt_x'
  });
  assert.deepEqual(verdict, { verdict: 'not_met', reason: 'Two are missing.' });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.options.user, user);
  assert.equal(call.options.tools, undefined);
  assert.equal(call.options.responseFormat, 'json');
  assert.equal(call.retries, 3);
  assert.equal(call.telemetry.autoRun, false);
  assert.equal(call.telemetry.purpose, 'goal-check');

  const garbled = await runGoalCheck({
    goal: GOAL,
    messages: [],
    model,
    user,
    llm: { complete: async () => ({ content: 'sure!' }) }
  });
  assert.equal(garbled.verdict, 'failed');
});

test('the stored question keeps the goal’s condition, cut to size, and nothing else of it', async () => {
  const { storableMessageExtras } = await import('../../services/chat/ChatRepository.js');
  assert.deepEqual(
    storableMessageExtras({ metadata: { goal: { doneWhen: 'tests pass', x: 1 } } }),
    {
      metadata: { goal: { doneWhen: 'tests pass' } }
    }
  );
  assert.deepEqual(storableMessageExtras({ metadata: { goal: {} } }), {
    metadata: { goal: { doneWhen: null } }
  });
  assert.equal(
    storableMessageExtras({ metadata: { goal: { doneWhen: 'x'.repeat(5000) } } }).metadata.goal
      .doneWhen.length,
    2000
  );
  assert.deepEqual(storableMessageExtras({ metadata: { goal: 'yes' } }), {});
  assert.deepEqual(
    storableMessageExtras({ metadata: { inputMode: 'voice', goal: { doneWhen: null } } }),
    { metadata: { inputMode: 'voice', goal: { doneWhen: null } } }
  );
});

test('the checks and the end of a goal are counted with closed labels only', async () => {
  const { initializeMetrics, METRIC_LABEL_KEYS } = await import('../../telemetry/metrics.js');
  const byName = {};
  const instrument = name => {
    byName[name] = [];
    const push = (value, labels) => byName[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
  const { loop } = makeLoop([
    toolTurn('c1', 'a'),
    textTurn('A.'),
    toolTurn('c2', 'b'),
    textTurn('B.')
  ]);
  const { check } = scripted([
    { verdict: 'not_met', reason: 'Secret supplier name is missing.' },
    { verdict: 'met', reason: 'ok' }
  ]);
  await run(loop, goalSeam({ check }));
  assert.deepEqual(
    byName['ihub.agents.goal.checks'].map(([, labels]) => labels),
    [{ 'ihub.goal.verdict': 'not_met' }, { 'ihub.goal.verdict': 'met' }]
  );
  assert.deepEqual(byName['ihub.agents.goal.runs'], [[1, { 'ihub.goal.outcome': 'met' }]]);
  const allowed = new Set(METRIC_LABEL_KEYS);
  for (const name of ['ihub.agents.goal.checks', 'ihub.agents.goal.runs']) {
    for (const [, labels] of byName[name]) {
      for (const key of Object.keys(labels)) assert.ok(allowed.has(key), key);
      assert.doesNotMatch(JSON.stringify(labels), /Secret|supplier/i, 'no reason text');
    }
  }
});

test('a run that uses up its token budget ends needing attention with budget_tokens', async () => {
  const { loop } = makeLoop([toolTurn('c1', 'suppliers'), textTurn('Supplier A so far.')]);
  const { check } = scripted([{ verdict: 'not_met', reason: 'B and C are missing.' }]);
  const seam = goalSeam({ check });
  // One model call uses 110 tokens: the next answer is forced, without tools.
  const { runId, frames } = await run(loop, seam, {
    policies: { budgets: { maxTokensPerRun: 100 } }
  });
  const end = peekRunEnd(runId);
  assert.equal(end.endState, 'needs_attention');
  assert.equal(end.reason, 'budget_tokens');
  assert.deepEqual(end.open, ['B and C are missing.']);
  assert.ok(end.action);
  assert.equal(seam.state().outcome, 'budget_tokens');
  const last = frames.filter(f => f.type === SSE_V2_EVENTS.GOAL_CHECKED).at(-1);
  assert.equal(last.data.outcome, 'not_met');
  goalCheckedData.parse(last.data);
});

test('a run that uses up its tool rounds ends needing attention with budget_rounds', async () => {
  const { loop } = makeLoop([toolTurn('c1', 'a'), textTurn('A only.')]);
  const { check } = scripted([{ verdict: 'not_met', reason: 'B is missing.' }]);
  const seam = goalSeam({ check });
  const { runId } = await run(loop, seam, { policies: { budgets: { maxToolRounds: 1 } } });
  const end = peekRunEnd(runId);
  assert.equal(end.reason, 'budget_rounds');
  assert.equal(end.endState, 'needs_attention');
});

test('a text-only answer past the token budget ends with budget_tokens and starts no other call', async () => {
  const { loop, requests } = makeLoop([textTurn('Supplier A so far.'), textTurn('never asked')]);
  const { check, seen } = scripted([{ verdict: 'not_met', reason: 'B and C are missing.' }]);
  const seam = goalSeam({ check });
  // The one answer uses 110 tokens, with no tool call to pass the gates.
  const { runId } = await run(loop, seam, { policies: { budgets: { maxTokensPerRun: 100 } } });
  assert.equal(seen.length, 1);
  assert.equal(peekRunEnd(runId).reason, 'budget_tokens');
  assert.equal(requests.length, 1, 'no further model call');
});

test('text-only answers that use up the rounds end with budget_rounds', async () => {
  const { loop } = makeLoop([textTurn('A.'), textTurn('A and B.')]);
  const { check } = scripted([
    { verdict: 'not_met', reason: 'B is missing.' },
    { verdict: 'not_met', reason: 'C is missing.' }
  ]);
  const seam = goalSeam({ check, maxChecks: 5 });
  const { runId } = await run(loop, seam, { policies: { budgets: { maxToolRounds: 2 } } });
  const end = peekRunEnd(runId);
  assert.equal(end.reason, 'budget_rounds');
  assert.deepEqual(end.open, ['C is missing.']);
});

test('a met goal at the budget stands; the budget does not override it', async () => {
  const { loop } = makeLoop([toolTurn('c1', 'a'), textTurn('All three.')]);
  const { check } = scripted([{ verdict: 'met', reason: 'Done.' }]);
  const seam = goalSeam({ check });
  const { runId } = await run(loop, seam, { policies: { budgets: { maxToolRounds: 1 } } });
  assert.equal(seam.state().outcome, 'met');
  assert.equal(peekRunEnd(runId), null);
});

test('the time limit of the run settles the goal with budget_time; a plain stop does not', async () => {
  const { abortCause } = await import('../../services/chat/abortCause.js');
  for (const [kind, expected] of [
    ['time_limit', 'budget_time'],
    ['user_stop', null]
  ]) {
    const { loop } = makeLoop([toolTurn('c1', 'a'), textTurn('never reached')]);
    const { check, seen } = scripted([]);
    const seam = goalSeam({ check });
    const controller = new AbortController();
    const { runId } = await run(loop, seam, {
      signal: controller.signal,
      executeTool: async () => {
        controller.abort(abortCause(kind));
        return 'partial';
      }
    }).catch(err => ({ runId: `run-goal-${runCounter}`, err }));
    assert.equal(seen.length, 0, 'no answer reached the check');
    const end = peekRunEnd(runId);
    if (expected) {
      assert.equal(end.reason, expected);
      assert.equal(end.endState, 'needs_attention');
    } else {
      assert.equal(end, null, `${kind} leaves the end to the stop`);
    }
  }
});

test('a goal that may go on in a new run says so in its end', async () => {
  const { loop } = makeLoop([toolTurn('c1', 'a'), textTurn('A only.')]);
  const { check } = scripted([{ verdict: 'not_met', reason: 'B is missing.' }]);
  const asked = [];
  const seam = goalSeam({
    check,
    continueGoal: handover => {
      asked.push(handover);
      return true;
    }
  });
  const { runId } = await run(loop, seam, { policies: { budgets: { maxToolRounds: 1 } } });
  const end = peekRunEnd(runId);
  assert.equal(end.reason, 'budget_rounds');
  assert.equal(end.continues, true);
  assert.match(end.action, /goes on in a new run/);
  assert.deepEqual(asked, [
    {
      reason: 'budget_rounds',
      result: 'The run used up its tool rounds before the goal was met.',
      open: ['B is missing.']
    }
  ]);
});

test('a goal whose hand-over fails ends as before', async () => {
  const { loop } = makeLoop([toolTurn('c1', 'a'), textTurn('A only.')]);
  const { check } = scripted([{ verdict: 'not_met', reason: 'B is missing.' }]);
  const seam = goalSeam({
    check,
    continueGoal: () => {
      throw new Error('no queue');
    }
  });
  const { runId } = await run(loop, seam, { policies: { budgets: { maxToolRounds: 1 } } });
  const end = peekRunEnd(runId);
  assert.equal(end.reason, 'budget_rounds');
  assert.equal(end.continues, undefined);
  assert.match(end.action, /send the goal again/);
});

test('the time limit is watched from the first call a resumed run makes, before any step', async () => {
  const { abortCause } = await import('../../services/chat/abortCause.js');
  const { check } = scripted([]);
  const seam = goalSeam({ check });
  const controller = new AbortController();
  const runId = `run-goal-resumed-${++runCounter}`;
  // A run continued after an approval runs the approved call before its
  // first step: only the call's hook has seen the run's signal.
  await seam.preTool({ runId, signal: controller.signal, messages: [] }, {});
  controller.abort(abortCause('time_limit'));
  const end = peekRunEnd(runId);
  assert.equal(end?.reason, 'budget_time');
  assert.equal(end.endState, 'needs_attention');
});

test('each check goes into the ledger too, and a re-sync rebuilds its frame', async () => {
  const { runLog, events } = await captureRunLog();
  const { runId } = await runLog.startRun({ kind: 'chat', user: { id: 'user-ada' } });
  const { loop } = makeLoop(
    [toolTurn('c1', 'suppliers'), textTurn('A.'), toolTurn('c2', 'b'), textTurn('B.')],
    { runLog }
  );
  const { check } = scripted([
    { verdict: 'not_met', reason: 'B is missing.' },
    { verdict: 'met', reason: 'ok' }
  ]);
  const { frames } = await run(loop, goalSeam({ check }), { runId });
  const live = frames.filter(frame => frame.type === SSE_V2_EVENTS.GOAL_CHECKED);
  const ledger = events.filter(
    event => event.runId === runId && event.type === RUN_LOG_EVENTS.GOAL_CHECK
  );
  assert.equal(ledger.length, live.length);
  const resynced = ledger.flatMap(event => projectLedgerEvent(event));
  assert.deepEqual(
    resynced.map(envelope => [envelope.type, envelope.data]),
    live.map(frame => [frame.type, frame.data]),
    'a reload shows the same rows'
  );
});

test('the goal’s end is in the ledger, so a restarted server restores it', async () => {
  const { runLog, events } = await captureRunLog();
  const { runId } = await runLog.startRun({ kind: 'chat', user: { id: 'user-ada' } });
  const { loop } = makeLoop([toolTurn('c1', 'a'), textTurn('A only.')], { runLog });
  const { check } = scripted([{ verdict: 'not_met', reason: 'B is missing.' }]);
  await run(loop, goalSeam({ check }), {
    runId,
    policies: { budgets: { maxToolRounds: 1 } }
  });
  const live = peekRunEnd(runId);
  assert.equal(live.reason, 'budget_rounds');
  const ledger = events.filter(event => event.runId === runId);

  resetRunEnds(); // the restart: memory is gone, the ledger is not
  const restored = restoreGoalEnd(runId, ledger);
  assert.deepEqual(restored, live);
  assert.deepEqual(peekRunEnd(runId), live);
  assert.equal(restoreGoalEnd(runId, ledger), null, 'an end already held stands');
});

test('a ledger whose last check carries no end restores nothing', () => {
  const ledger = [
    { type: RUN_LOG_EVENTS.GOAL_CHECK, data: { end: { reason: 'budget_time' } } },
    { type: RUN_LOG_EVENTS.GOAL_CHECK, data: { outcome: 'met' } }
  ];
  assert.equal(restoreGoalEnd('run-restore-none', ledger), null);
  assert.equal(peekRunEnd('run-restore-none'), null);
});

test('a goal that goes on in a new run is restored as going on', async () => {
  const { runLog, events } = await captureRunLog();
  const { runId } = await runLog.startRun({ kind: 'chat', user: { id: 'user-ada' } });
  const { loop } = makeLoop([toolTurn('c1', 'a'), textTurn('A only.')], { runLog });
  const { check } = scripted([{ verdict: 'not_met', reason: 'B is missing.' }]);
  await run(loop, goalSeam({ check, continueGoal: () => true }), {
    runId,
    policies: { budgets: { maxToolRounds: 1 } }
  });
  const live = peekRunEnd(runId);
  assert.equal(live.continues, true);

  resetRunEnds();
  const restored = restoreGoalEnd(
    runId,
    events.filter(event => event.runId === runId)
  );
  assert.equal(restored.continues, true, 'a restart does not notify a goal that goes on');
  assert.equal(restored.action, live.action);
});

test('a run that used up its tokens before an approval gets the approved result, then answers without tools', async () => {
  const { loop, requests } = makeLoop([textTurn('A only.'), textTurn('never asked')]);
  const { check } = scripted([{ verdict: 'not_met', reason: 'B is missing.' }]);
  const call = {
    id: 'c1',
    type: 'function',
    function: { name: 'webSearch', arguments: JSON.stringify({ query: 'a' }) }
  };
  const { runId } = await run(loop, goalSeam({ check }), {
    messages: [
      { role: 'system', content: 'You are an agent.' },
      { role: 'user', content: GOAL.text },
      { role: 'assistant', content: '', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'c1', content: 'awaiting_approval' }
    ],
    resume: { pendingCalls: [{ call, disposition: 'run' }] },
    // What the run spent before the pause already reaches the limit.
    policies: { budgets: { maxTokensPerRun: 100, spentTokens: 100 } }
  });
  assert.equal(requests.length, 1, 'one final call, no retry');
  assert.ok(!(requests[0].tools || []).length, 'the final call offers no tools');
  assert.ok(requests[0].messages.some(m => m.role === 'tool' && /results for a/.test(m.content)));
  assert.equal(peekRunEnd(runId).reason, 'budget_tokens');
});

test('the answer after a full context still counts against the budgets', async () => {
  const overflow = () =>
    textResponse(
      '{"error":{"code":"context_length_exceeded","message":"maximum context length is 8192 tokens"}}',
      { status: 400 }
    );
  const { loop, requests } = makeLoop([
    toolTurn('c1', 'a'),
    overflow,
    textTurn('A only.'),
    textTurn('never asked')
  ]);
  const { check } = scripted([{ verdict: 'not_met', reason: 'B is missing.' }]);
  const { runId } = await run(loop, goalSeam({ check }), {
    policies: {
      budgets: { maxTokensPerRun: 200 },
      context: { strategy: 'digest', compactThresholdTokens: 100_000 }
    }
  });
  assert.ok(!(requests.at(-1).tools || []).length, 'the context fallback answered without tools');
  assert.equal(peekRunEnd(runId).reason, 'budget_tokens');
  assert.equal(requests.length, 3, 'no further model call');
});
