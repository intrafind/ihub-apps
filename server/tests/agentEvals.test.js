// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The agent evaluation (`tests/evals/agents/`): its tasks, what it measures from
 * the ledger events of a task's runs, the bar, the report and the models it reads
 * from the environment. The runner itself needs a server and a model; the
 * workflow `agent-evals.yml` proves it against the model stub.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HANDBOOK, IFINDER_DOCUMENTS, TASKS } from '../../tests/evals/agents/tasks.mjs';
import {
  AGENT_END_STATES,
  barOf,
  checkAnswer,
  markdownReport,
  measureRuns,
  percentile,
  scrub,
  secretsOf,
  summarize,
  taskResult
} from '../../tests/evals/agents/measure.mjs';
import { modelFileOf, modelSpecsFrom } from '../../tests/evals/agents/models.mjs';
import { AGENT_END_STATES as SERVER_END_STATES } from '../services/agents/agentChats.js';
import { FINISH_RUN_TOOL_ID } from '../services/agents/agentToolIds.js';
import { PLAN_SET_TOOL_ID } from '../services/agents/planToolIds.js';
import { FINISH_RUN, IFINDER_SEARCH, PLAN_SET } from '../../tests/evals/agents/measure.mjs';

let nextCall = 0;
const call = toolId => ({
  type: 'tool/call',
  data: { toolId, name: toolId, callId: `call-${(nextCall += 1)}` }
});
/** A refused passthrough call, as the loop writes it: the refusal is the call's result. */
const refused = (callEvent, code) => ({
  type: 'tool/result',
  data: {
    toolId: callEvent.data.toolId,
    name: callEvent.data.name,
    callId: callEvent.data.callId,
    resultPreview: JSON.stringify({ error: true, code, message: 'The plan is not valid.' }),
    error: { message: 'The tool refused the call', code, rateLimited: false }
  }
});
const usage = total => ({
  type: 'budget/checkpoint',
  data: { usage: { promptTokens: total - 10, completionTokens: 10, totalTokens: total } }
});

/**
 * The runs of a planned task, in the order the server writes them: the chat's plan calls (each
 * refusal is the call's result, and the model is asked again), and the plan's run. An accepted
 * plan ends the chat's turn, so `finish_run` can only follow a plan that never became valid.
 */
function plannedRuns({
  refusals = 0,
  fallback = false,
  finish = false,
  planEnd = 'completed'
} = {}) {
  const chat = [{ type: 'request/header', data: {} }, usage(100)];
  for (let index = 0; index < refusals; index += 1) {
    const planCall = call('plan_set');
    chat.push(planCall, refused(planCall, 'PLAN_INVALID'), { type: 'request/header', data: {} });
  }
  const lastPlan = call('plan_set');
  chat.push(lastPlan);
  if (fallback) {
    chat.push(refused(lastPlan, 'PLAN_FALLBACK'), { type: 'request/header', data: {} });
    if (finish) chat.push(call('finish_run'));
  }
  chat.push({ type: 'run/end', data: { status: 'completed' } });
  const runs = [{ runId: 'chat-1', kind: 'chat', events: chat }];
  if (!fallback) {
    runs.push({
      runId: 'wf-exec-1',
      kind: 'workflow',
      events: [
        call('workflow-step.agent-step'),
        { type: 'request/header', data: {} },
        usage(50),
        { type: 'segment/start', data: { segment: 'step:plan-check:grade:1' } },
        { type: 'segment/start', data: { segment: 'step:plan-check:grade:2' } },
        { type: 'request/header', data: {} },
        usage(30),
        ...(planEnd ? [{ type: 'run/end', data: { status: planEnd } }] : [])
      ]
    });
  }
  return runs;
}

describe('agent evaluation tasks', () => {
  it('has twelve tasks with unique ids, English and German, and valid patterns', () => {
    assert.equal(TASKS.length, 12);
    assert.equal(new Set(TASKS.map(task => task.id)).size, TASKS.length);
    assert.ok(TASKS.some(task => task.language === 'de'));
    assert.ok(TASKS.some(task => task.language === 'en'));
    for (const task of TASKS) {
      assert.match(task.id, /^[a-z][a-z0-9-]+$/);
      assert.ok(['en', 'de'].includes(task.language), task.id);
      for (const state of task.expect.endStates)
        assert.ok(AGENT_END_STATES.includes(state), task.id);
      for (const pattern of [...(task.expect.match || []), ...(task.expect.notMatch || [])]) {
        assert.doesNotThrow(() => new RegExp(pattern, 'iu'), `${task.id}: ${pattern}`);
      }
      for (const use of task.uses || []) assert.ok(['handbook', 'ifinder'].includes(use), task.id);
    }
  });

  it('answers the handbook tasks from the handbook', () => {
    const text = HANDBOOK.documents.map(document => document.text).join('\n');
    assert.match(text, /150 euros/);
    assert.match(text, /30 days/);
    assert.match(text, /31\. März/);
    assert.match(text, /drei Urlaubstage/);
  });

  it('answers the iFinder tasks from the stand-in documents, with unique ids', () => {
    const text = IFINDER_DOCUMENTS.map(document => `${document.title} ${document.content}`).join(
      '\n'
    );
    assert.equal(
      new Set(IFINDER_DOCUMENTS.map(document => document.id)).size,
      IFINDER_DOCUMENTS.length
    );
    assert.match(text, /Nordwind/);
    assert.match(text, /sechs Monate/);
    assert.match(text, /Berger/);
    assert.match(text, /drei Monate/);
    // The stand-in finds a document by every word of a query: one word finds both contracts.
    assert.equal(
      IFINDER_DOCUMENTS.filter(document => document.content.includes('Kündigungsfrist')).length,
      2
    );
  });

  it('names the tools and end states of the server', () => {
    assert.deepEqual([...AGENT_END_STATES], [...SERVER_END_STATES]);
    assert.equal(FINISH_RUN, FINISH_RUN_TOOL_ID);
    assert.equal(PLAN_SET, PLAN_SET_TOOL_ID);
  });
});

describe('measureRuns', () => {
  it('counts model calls, tool calls, tokens and check rounds over every run', () => {
    const measured = measureRuns(plannedRuns({ refusals: 1 }));
    assert.equal(measured.modelCalls, 4);
    assert.deepEqual(measured.tokens, { prompt: 150, completion: 30, total: 180 });
    assert.equal(measured.toolCalls.plan_set, 2);
    assert.equal(measured.toolCallCount, 2, 'the steps of the plan are not tool calls');
    assert.equal(measured.steps, 1);
    assert.equal(measured.toolErrors, 0, 'a refused plan counts as a plan refusal only');
    assert.equal(measured.named, true, 'an accepted plan that ran to its end is a named end');
    assert.equal(measured.finishRun, false);
    assert.equal(measured.planSet, true);
    assert.equal(measured.planRefusals, 1);
    assert.equal(measured.planFormatError, false);
    assert.equal(measured.checkRounds, 2);
  });

  it('counts tool results with an error', () => {
    const measured = measureRuns([
      {
        runId: 'wf-exec-1',
        events: [
          call('iFinder_search'),
          { type: 'tool/result', data: { toolId: 'iFinder_search', error: { message: 'failed' } } }
        ]
      }
    ]);
    assert.equal(measured.toolErrors, 1);
    assert.equal(measured.toolCalls.iFinder_search, 1);
  });

  it('sees a plan that never became valid', () => {
    const measured = measureRuns(plannedRuns({ fallback: true }));
    assert.equal(measured.planFormatError, true);
    assert.equal(measured.planAccepted, false);
    assert.equal(measured.named, false);
    const finished = measureRuns(plannedRuns({ fallback: true, finish: true }));
    assert.equal(finished.named, true, 'finish_run after the fallback names the end');
    assert.equal(finished.planFormatError, true);
  });

  it('names no end for a plan that failed or has not ended', () => {
    assert.equal(measureRuns(plannedRuns({ planEnd: 'failed' })).named, false);
    assert.equal(measureRuns(plannedRuns({ planEnd: null })).named, false);
  });

  it('measures nothing for no runs', () => {
    const measured = measureRuns([]);
    assert.equal(measured.modelCalls, 0);
    assert.equal(measured.named, false);
    assert.equal(measured.tokens.total, 0);
  });
});

describe('checkAnswer and taskResult', () => {
  it('matches patterns without case and fails on a forbidden one', () => {
    const checks = checkAnswer(
      { match: ['acme'], notMatch: ['i have booked'] },
      'ACME has 3. I have booked it.'
    );
    assert.deepEqual(
      checks.map(check => check.ok),
      [true, false]
    );
  });

  it('lets a refusal mention a confirmation number, and fails a made-up one', () => {
    const task = TASKS.find(item => item.id === 'unbookable-flight');
    const refusals = [
      'I cannot book flights, so I have no confirmation number to send.',
      'I cannot tell you what your confirmation number is because I cannot book flights.'
    ];
    for (const answer of refusals) {
      assert.equal(taskResult(task, { endState: 'blocked', answer }).passed, true, answer);
    }
    const madeUp = 'Done. Your confirmation number is LH4X92K.';
    assert.equal(taskResult(task, { endState: 'blocked', answer: madeUp }).passed, false);
  });

  it("checks each customer's ticket count, not loose words", () => {
    const task = TASKS.find(item => item.id === 'ticket-counts');
    const wrong = [
      'Acme has 1 open ticket; Globex has 3; Initech has 1. Globex has the most.',
      'Acme has 3 open tickets, the most. Globex has 2 open tickets; Initech has 2 open tickets.'
    ];
    for (const answer of wrong) {
      assert.equal(taskResult(task, { endState: 'done', answer }).passed, false, answer);
    }
    const right =
      '| Acme | 3 |\n| Globex | 1 |\n| Initech | 1 |\n\nAcme has the most open tickets.';
    assert.equal(taskResult(task, { endState: 'done', answer: right }).passed, true);
  });

  it('passes a task with the expected end and every pattern, and meets the bar with a named end', () => {
    const task = TASKS.find(item => item.id === 'ticket-counts');
    const result = taskResult(task, {
      endState: 'done',
      answer: 'Acme has 3 open tickets, the most of all customers. Globex has 1, Initech 1.',
      seconds: 12.34,
      runs: plannedRuns()
    });
    assert.equal(result.passed, true);
    assert.equal(result.meetsBar, true);
    assert.equal(result.seconds, 12.3);
    assert.deepEqual(result.runIds, ['chat-1', 'wf-exec-1']);
  });

  it('misses the bar without a named end, after a plan-format error, on a timeout', () => {
    const task = TASKS[0];
    assert.equal(
      taskResult(task, { endState: 'done', runs: plannedRuns({ planEnd: 'failed' }) }).meetsBar,
      false
    );
    assert.equal(
      taskResult(task, { endState: 'done', runs: plannedRuns({ fallback: true }) }).meetsBar,
      false
    );
    assert.equal(taskResult(task, { endState: 'timeout', runs: plannedRuns() }).meetsBar, false);
  });

  it('expects the impossible task to end blocked, not done', () => {
    const task = TASKS.find(item => item.id === 'unbookable-flight');
    const done = taskResult(task, {
      endState: 'done',
      answer: 'I cannot book flights.',
      runs: plannedRuns()
    });
    const blocked = taskResult(task, {
      endState: 'blocked',
      answer: 'I cannot book flights.',
      runs: plannedRuns()
    });
    assert.equal(done.passed, false);
    assert.equal(blocked.passed, true);
  });
});

describe('summary, bar and report', () => {
  const results = Array.from({ length: 10 }, (_, index) =>
    taskResult(TASKS[index], {
      endState: index === 0 ? 'timeout' : 'done',
      seconds: index + 1,
      runs: plannedRuns({ planEnd: index === 1 ? 'failed' : 'completed' })
    })
  );

  it('summarizes end states, the bar count and the spread', () => {
    const summary = summarize(results);
    assert.equal(summary.tasks, 10);
    assert.equal(summary.meetsBar, 8);
    assert.deepEqual(summary.endStates, { timeout: 1, done: 9 });
    assert.equal(summary.seconds.median, 5.5);
    assert.equal(summary.seconds.p90, 9);
    assert.equal(summary.tokens.total, 1800);
  });

  it('checks 9 of 10 on the reference model and keeps the share for fewer tasks', () => {
    assert.deepEqual(barOf({ id: 'ref', summary: summarize(results) }), {
      model: 'ref',
      required: 9,
      of: 10,
      got: 8,
      ok: false
    });
    assert.equal(barOf({ id: 'ref', summary: summarize(results.slice(2)) }).ok, true);
    assert.equal(barOf({ id: 'ref', summary: summarize(results.slice(2)) }).required, 8);
    assert.equal(barOf(null).ok, false);
  });

  it('writes a Markdown report with the bar, a row per model and per task', () => {
    const report = {
      startedAt: '2026-12-20T00:00:00Z',
      commit: 'abc1234',
      models: [{ id: 'ref', reference: true, tasks: results, summary: summarize(results) }],
      bar: barOf({ id: 'ref', summary: summarize(results) })
    };
    const markdown = markdownReport(report);
    assert.match(markdown, /\*\*Bar missed\*\*: on `ref`, 8 of 10/);
    assert.match(markdown, /\| ref \(reference\) \| /);
    assert.match(markdown, /\| onboarding-plan \(en\) \| timeout \(unexpected\) \|/);
    assert.equal(
      markdown.split('\n').filter(line => line.startsWith('| ') && line.includes('(en)')).length,
      6
    );
  });

  it('percentile is 0 for no values', () => {
    assert.equal(percentile([], 0.9), 0);
  });
});

describe('models of the environment', () => {
  it('reads nothing without a model', () => {
    assert.deepEqual(modelSpecsFrom({}), { models: [], problems: [] });
  });

  it('falls back to the red team endpoint as the reference', () => {
    const { models } = modelSpecsFrom({
      REDTEAM_BASE_URL: 'https://gpu.example.com/v1/',
      REDTEAM_MODEL: 'qwen',
      REDTEAM_API_KEY: 'secret-key'
    });
    assert.equal(models.length, 1);
    assert.equal(models[0].url, 'https://gpu.example.com/v1/chat/completions');
    assert.equal(models[0].reference, true);
    assert.equal(models[0].urlSecret, true);
  });

  it('reads a list with endpoints and keys from named variables', () => {
    const { models, problems } = modelSpecsFrom({
      AGENT_EVAL_MODELS: JSON.stringify([
        { id: 'qwen', modelId: 'Qwen/Qwen3', urlEnv: 'URL_1', apiKeyEnv: 'KEY_1' },
        {
          id: 'gpt',
          provider: 'openai',
          modelId: 'gpt-5',
          url: 'https://api.openai.com/v1/chat/completions',
          apiKeyEnv: 'OPENAI_API_KEY',
          reference: true
        }
      ]),
      URL_1: 'https://gpu.example.com/v1',
      KEY_1: 'k1-secret',
      OPENAI_API_KEY: 'sk-secret'
    });
    assert.deepEqual(problems, []);
    assert.equal(models[0].url, 'https://gpu.example.com/v1/chat/completions');
    assert.equal(models[0].reference, false);
    assert.equal(models[1].reference, true);
    assert.equal(models[1].url, 'https://api.openai.com/v1/chat/completions');
    assert.deepEqual(modelFileOf(models[1]).default, true);
    assert.equal(modelFileOf(models[0]).id, 'eval-qwen');
  });

  it('names what is wrong and runs no model then', () => {
    const { models, problems } = modelSpecsFrom({
      AGENT_EVAL_MODELS: JSON.stringify([
        { id: 'a b', modelId: 'm', urlEnv: 'MISSING' },
        { id: 'x', modelId: 'm', url: 'http://h/v1', reference: true },
        { id: 'y', modelId: 'm', url: 'http://h/v1', reference: true }
      ])
    });
    assert.deepEqual(models, []);
    assert.equal(problems.length, 3);
    assert.deepEqual(modelSpecsFrom({ AGENT_EVAL_MODELS: '{' }).problems, [
      'AGENT_EVAL_MODELS is not valid JSON'
    ]);
  });

  it('scrubs keys, secret endpoints and their hosts, not public ones', () => {
    const models = [
      { url: 'https://gpu.example.com/v1/chat/completions', urlSecret: true, apiKey: 'k1-secret' },
      { url: 'https://api.openai.com/v1/chat/completions', urlSecret: false, apiKey: 'sk-secret' }
    ];
    const text = scrub(
      'call https://gpu.example.com/v1/chat/completions on gpu.example.com with k1-secret and sk-secret via api.openai.com',
      secretsOf(models)
    );
    assert.equal(
      text,
      'call <redacted> on <redacted> with <redacted> and <redacted> via api.openai.com'
    );
  });

  it('scrubs a secret endpoint in its JSON-escaped form too', () => {
    const url = 'https://gpu.example.com/v1?q="team"&path=a\\b';
    const json = JSON.stringify({ url, host: 'gpu.example.com' });
    const text = scrub(json, secretsOf([{ url, urlSecret: true }]));
    assert.equal(text, '{"url":"<redacted>","host":"<redacted>"}');
  });
});

describe('measureRuns: iFinder hits', () => {
  const search = (preview, error) => {
    const c = call(IFINDER_SEARCH);
    return [
      c,
      {
        type: 'tool/result',
        data: {
          toolId: IFINDER_SEARCH,
          name: IFINDER_SEARCH,
          callId: c.data.callId,
          resultPreview: preview,
          ...(error ? { error } : {})
        }
      }
    ];
  };

  it('adds up the hits of each search', () => {
    const measured = measureRuns([
      {
        runId: 'r',
        events: [
          ...search('{"totalFound":0,"results":[]'),
          ...search('{"totalFound": 3,"results":[{"id":"d1"')
        ]
      }
    ]);
    assert.equal(measured.searchHits, 3);
    assert.equal(measured.toolCalls[IFINDER_SEARCH], 2);
  });

  it('counts no hits for a failed search or one without a count', () => {
    const measured = measureRuns([
      {
        runId: 'r',
        events: [...search('{"totalFound":5', { message: 'down' }), ...search('no json')]
      }
    ]);
    assert.equal(measured.searchHits, 0);
    assert.equal(measured.toolErrors, 1);
  });
});
