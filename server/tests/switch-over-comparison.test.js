// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Comparing answers over the admin API: who may, what is asked, what stays a secret until
 * somebody rated, and which answers count.
 */
import { BASE, exported, gpt, startSwitchOverApi } from './helpers/switchOverApi.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import config from '../config.js';
import { runService } from '../services/run/RunService.js';
import { requestOf } from '../services/switchOver/comparison.js';
import { switchOverJobs } from '../services/switchOver/jobs.js';
import { SWITCH_OVER_LIMITS } from '../services/switchOver/limits.js';
import { jobStore } from '../services/switchOver/store.js';
import { turn } from './helpers/scriptedModel.js';

let api;
let env;
let base;
const call = (...args) => api.call(...args);
const created = (...args) => api.created(...args);
const importAll = (...args) => api.importAll(...args);

before(async () => {
  api = await startSwitchOverApi();
  ({ env, base } = api);
});
after(() => api.stop());

describe('comparing', () => {
  let run;
  let key;
  const path = () => `${BASE}/${run.id}`;

  before(async () => {
    api.who = env.user('ada', ['admins']);
    run = await created(exported([gpt('g-1', 'Compared')]));
    key = run.assistants[0].key;
  });

  it('needs an imported assistant', async () => {
    const early = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'Q' }]
    });
    assert.equal(early.status, 409);
    assert.equal(early.body.details.reason, 'notImported');
    await importAll(run);
    const none = await call('POST', `${path()}/_compare`, { assistant: key });
    assert.equal(none.status, 400);
    const model = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'Q' }],
      judgeModelId: 'nope'
    });
    assert.equal(model.status, 400);
  });

  it('gives nothing away until someone rated', async t => {
    env.script(t, [
      turn.text('NEW one'),
      turn.text('{"better":"same","reason":"Both say it."}'),
      turn.text('NEW two')
    ]);
    const started = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'One?', oldAnswer: 'OLD one' }, { question: 'Two?' }],
      judgeModelId: env.modelId
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const own = new URL(started.headers.get('location'), base).pathname;
    await switchOverJobs.idle();
    // The app that is switched off answered with its own instructions.
    assert.match(JSON.stringify(env.model.requests[0].body), /Be brief\./);

    const blind = (await call('GET', own)).body;
    assert.equal(blind.state, 'done');
    assert.deepEqual(Object.keys(blind.questions[0]).sort(), [
      'answers',
      'blind',
      'counted',
      'n',
      'question',
      'state',
      'variables'
    ]);
    assert.deepEqual(Object.values(blind.questions[0].answers).sort(), ['NEW one', 'OLD one']);
    // The judge saw the sides the person sees.
    const asked = env.model.requests[1].body;
    const prompt = (typeof asked === 'string' ? JSON.parse(asked) : asked).messages[1].content;
    assert.ok(prompt.includes(`<answerA>\n"${blind.questions[0].answers.A}"`));
    assert.equal(blind.judge, null);
    assert.equal(blind.people, null);
    assert.equal(blind.questions[1].blind, false);
    assert.equal(blind.questions[1].newAnswer, 'NEW two');

    const better = blind.questions[0].answers.A === 'NEW one' ? 'A' : 'B';
    const rated = await call('POST', `${own}/_rate`, { question: 1, better });
    assert.equal(rated.status, 200);
    assert.equal(rated.body.questions[0].rating, 'better');
    assert.equal(rated.body.questions[0].newSide, better);
    assert.deepEqual(rated.body.questions[0].judge, { verdict: 'same', reason: 'Both say it.' });
    assert.equal(rated.body.people.verdict, 'better');
    assert.equal(rated.body.judge.same, 1);
    const reasonOf = async question =>
      (await call('POST', `${own}/_rate`, { question, better: 'A' })).body.details.reason;
    assert.equal(await reasonOf(1), 'rated');
    assert.equal(await reasonOf(2), 'notRatable');

    const list = (await call('GET', `${path()}/comparisons`)).body;
    assert.equal(list.items[0].questions, undefined);
    assert.equal(list.items[0].counts.rated, 1);
    assert.equal((await call('DELETE', own)).status, 204);
    assert.equal((await call('GET', own)).status, 404);
  });

  it('refuses a rating after the sides were shown, and goes on after a failed answer', async t => {
    env.script(t, [turn.error(400, 'nope'), turn.text('NEW')]);
    const started = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [
        { question: 'One?', oldAnswer: 'OLD' },
        { question: 'Two?', oldAnswer: 'OLD' }
      ]
    });
    const own = new URL(started.headers.get('location'), base).pathname;
    await switchOverJobs.idle();
    const [failed, answered] = (await call('GET', own)).body.questions;
    assert.equal(failed.state, 'failed');
    assert.ok(failed.error.code);
    assert.equal(answered.blind, true);
    const shown = (await call('POST', `${own}/_reveal`)).body;
    assert.equal(shown.questions[1].newAnswer, 'NEW');
    const late = await call('POST', `${own}/_rate`, { question: 2, better: 'A' });
    assert.equal(late.status, 409);
    assert.equal(late.body.details.reason, 'revealed');
  });

  /** Start a comparison and wait for its end. */
  async function compared(body) {
    const started = await call('POST', `${path()}/_compare`, { assistant: key, ...body });
    const { path: own, job } = await api.finished(started);
    return { own, comparison: job };
  }
  const rate = (own, question, better = 'A') => call('POST', `${own}/_rate`, { question, better });

  it('shows no old answer before the new one is there', async t => {
    let own;
    let seen;
    env.script(t, [turn.text('NEW one'), turn.text('NEW two')]);
    const real = runService.run.bind(runService);
    let n = 0;
    t.mock.method(runService, 'run', async (...args) => {
      n += 1;
      if (n === 2) seen = (await call('GET', own)).body;
      return real(...args);
    });
    const { start } = switchOverJobs;
    t.mock.method(switchOverJobs, 'start', async function (...args) {
      const job = await start.apply(this, args);
      own = `${path()}/comparisons/${job.id}`;
      return job;
    });
    const { comparison } = await compared({
      questions: [
        { question: 'One?', oldAnswer: 'OLD one' },
        { question: 'Two?', oldAnswer: 'OLD two' }
      ]
    });
    assert.equal(seen.state, 'running');
    assert.equal(seen.questions[0].blind, true);
    assert.equal(seen.questions[1].state, 'waiting');
    assert.equal(seen.questions[1].oldAnswer, null);
    assert.ok(!JSON.stringify(seen).includes('OLD two'));
    assert.ok(Object.values(comparison.questions[1].answers).includes('OLD two'));
  });

  it('leaves an answer that reached its length out of the result', async t => {
    env.script(t, [
      turn.text('NEW cut', { finishReason: 'length' }),
      turn.text('NEW whole'),
      turn.text('{"better":"same","reason":"Equal."}')
    ]);
    const { own, comparison } = await compared({
      questions: [
        { question: 'Long?', oldAnswer: 'OLD long' },
        { question: 'Short?', oldAnswer: 'OLD short' }
      ],
      judgeModelId: env.modelId
    });
    assert.equal(comparison.counts.incomplete, 1);
    assert.equal(comparison.counts.unrated, 1);
    const [cut, whole] = comparison.questions;
    // Both are read blind; the first says that it does not count, not which answer is short.
    assert.deepEqual([cut.blind, cut.counted], [true, false]);
    assert.deepEqual([whole.blind, whole.counted], [true, true]);
    assert.equal('incomplete' in cut, false);
    assert.equal((await rate(own, 1)).body.details.reason, 'notRatable');
    const { body } = await rate(own, 2);
    assert.equal(body.counts.rated, 1);
    assert.equal(body.people.better + body.people.same + body.people.worse, 1);
    assert.equal(body.judge.same, 1);
    assert.equal(body.questions[0].blind, false);
    assert.equal(body.questions[0].incomplete, 'length');
    assert.equal(body.questions[0].judge, null);
    assert.equal(body.questions[1].incomplete, null);
  });

  it('gives an answer ten minutes and says when they were not enough', async t => {
    let spec;
    t.mock.method(runService, 'run', async (given, host) => {
      spec = given;
      return host.completed({
        runId: 'r',
        result: { content: 'NEW hasty', finishReason: 'stop', budgetReason: 'time' },
        model: { id: env.modelId },
        provenance: null
      });
    });
    const { comparison } = await compared({
      questions: [{ question: 'Slow?', oldAnswer: 'OLD slow' }]
    });
    assert.equal(spec.context.budget.maxWallClockMs, 600_000);
    assert.equal(spec.context.budget.timeoutMs, config.REQUEST_TIMEOUT);
    // Nothing is left to rate, so the sides are open.
    assert.equal(comparison.questions[0].blind, false);
    assert.equal(comparison.questions[0].incomplete, 'time');
    assert.equal(comparison.people, null);
  });

  it('leaves an answer it had to cut out of the result', async t => {
    const { answerChars } = SWITCH_OVER_LIMITS;
    env.script(t, [turn.text('x'.repeat(answerChars + 1))]);
    const { comparison } = await compared({ questions: [{ question: 'Q', oldAnswer: 'OLD' }] });
    assert.equal(comparison.questions[0].incomplete, 'length');
    assert.equal(comparison.questions[0].newAnswer.length, answerChars);
  });

  it('refuses a model that cannot run the app and says which one answered', async t => {
    const { getAppForRequest } = env.configCache;
    const other = t.mock.method(env.configCache, 'getAppForRequest', (...args) => ({
      ...getAppForRequest.apply(env.configCache, args),
      allowedModels: ['another-model']
    }));
    const refused = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'Q' }],
      modelId: env.modelId
    });
    assert.equal(refused.status, 400, refused.text);
    assert.equal(refused.body.code, 'VALIDATION_FAILED');
    assert.match(refused.body.detail, /cannot run this app/);
    other.mock.restore();
    env.script(t, [turn.text('NEW')]);
    const { comparison } = await compared({
      questions: [{ question: 'Q' }],
      modelId: env.modelId
    });
    assert.equal(comparison.questions[0].model, env.modelId);
  });

  it('keeps the old comparisons when it takes no new one', async t => {
    const kept = (await call('GET', `${path()}/comparisons`)).body.items.length;
    const { list } = jobStore;
    t.mock.method(jobStore, 'list', async (...args) => {
      const jobs = await list.apply(jobStore, args);
      const oldest = jobs.filter(job => job.kind === 'comparison').at(-1);
      // Fifty are kept, and other switch-overs fill the queue.
      return args.length > 0
        ? [...Array.from({ length: SWITCH_OVER_LIMITS.comparisons - 1 }, () => jobs[0]), oldest]
        : Array.from({ length: SWITCH_OVER_LIMITS.queuedJobs }, (_, index) => ({
            id: `other-${index}`,
            kind: 'import',
            switchOverId: 'other',
            state: 'queued',
            heartbeatAt: new Date().toISOString()
          }));
    });
    const busy = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'Q' }]
    });
    assert.equal(busy.status, 429, busy.text);
    assert.ok(busy.headers.get('retry-after'));
    t.mock.restoreAll();
    assert.equal((await call('GET', `${path()}/comparisons`)).body.items.length, kept);
  });

  it('asks only what was not compared yet', async t => {
    env.script(t, [turn.text('NEW'), turn.error(400, 'nope'), turn.text('NEW'), turn.text('NEW')]);
    const questions = [
      { question: 'First?' },
      { question: 'Second?', variables: { b: '1', a: '2' } }
    ];
    await compared({ questions });
    const rest = [
      { question: 'First?' },
      // The same question with other values is another one.
      { question: 'First?', variables: { a: '3' } },
      questions[1]
    ];
    const { comparison } = await compared({ questions: rest, skipCompared: true });
    assert.deepEqual(
      comparison.questions.map(({ question, variables }) => [question, variables]),
      [
        ['First?', { a: '3' }],
        ['Second?', { b: '1', a: '2' }]
      ]
    );
    const none = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: rest,
      skipCompared: true
    });
    assert.equal(none.status, 409, none.text);
    assert.equal(none.body.details.reason, 'allCompared');
  });

  it('is for those who may manage the app', async t => {
    env.script(t, [turn.text('NEW')]);
    const { own } = await compared({ questions: [{ question: 'Q', oldAnswer: 'OLD' }] });
    api.who = env.user('carl', ['editors']);
    t.after(() => {
      api.who = env.user('ada', ['admins']);
    });
    for (const [method, address, body] of [
      ['GET', own],
      ['POST', `${own}/_rate`, { question: 1, better: 'A' }],
      ['POST', `${own}/_reveal`],
      ['POST', `${own}/_cancel`],
      ['DELETE', own]
    ]) {
      const { status, body: problem } = await call(method, address, body);
      assert.equal(status, 403, `${method} ${address}`);
      assert.equal(problem.code, 'FORBIDDEN');
    }
    assert.deepEqual((await call('GET', `${path()}/comparisons`)).body.items, []);
  });
});

describe('comparing an app with a form', () => {
  const FORM = {
    startForm: { enabled: true },
    variables: [{ name: 'city', label: { en: 'City' } }, { name: 'days' }],
    prompt: { en: 'City: {{city}}\nDays: {{days}}' }
  };
  const message = (app, question) =>
    requestOf(app, { question: 'Typed', variables: {}, ...question }, 'en');

  it('sends what the start form sends', () => {
    const variables = { city: 'Ulm' };
    assert.deepEqual(message(FORM, { question: 'City: Ulm', variables, fromForm: true }), {
      content: 'City: Ulm\nDays:',
      promptTemplate: false
    });
    assert.deepEqual(message(FORM, { variables }), {
      content: 'City: Ulm\nDays:\n\nTyped',
      promptTemplate: false
    });
    assert.deepEqual(message(FORM, {}), { content: 'Typed', promptTemplate: false });
  });

  it('leaves out a prompt with fields nobody filled in, and keeps any other', () => {
    const app = { ...FORM, startForm: undefined };
    assert.equal(message(app, {}).promptTemplate, false);
    assert.equal(message(app, { variables: { city: 'Ulm' } }).promptTemplate, true);
    assert.equal(message({ prompt: { en: 'Translate: {{content}}' } }, {}).promptTemplate, true);
    assert.equal(message({}, {}).promptTemplate, true);
  });

  it('asks a form of the export with the values of its test', async t => {
    const DATE = '2026-05-01T10:00:00.000Z';
    const AGENT = '11111111-1111-4111-8111-111111111111';
    const run = await created({
      'agent.json': JSON.stringify({
        status: 'success',
        agent: {
          id: AGENT,
          name: 'Trips',
          description: 'Plans trips',
          instruction: 'Plan.',
          inputType: 'STRUCTURED',
          inputFields: [
            {
              type: 'TEXT',
              label: 'City name',
              slug: 'city.name',
              order: 0,
              required: true,
              options: []
            },
            { type: 'TEXT', label: 'Days', slug: 'days', order: 1, required: false, options: [] }
          ],
          actions: [],
          attachments: [],
          createdAt: DATE,
          updatedAt: DATE
        }
      }),
      'evals.json': JSON.stringify({
        evals: [{ id: 'eval', agentId: AGENT, name: 'Basics', testCaseCount: 1 }]
      }),
      'run.json': JSON.stringify({
        run: {
          id: 'run',
          evalId: 'eval',
          runMode: 'SAFE',
          status: 'COMPLETED',
          results: [
            {
              id: 'r',
              testCaseId: 'c',
              status: 'COMPLETED',
              input: { promptText: null, fieldInputs: { 'city.name': 'Ulm' } },
              output: 'OLD'
            }
          ]
        }
      })
    });
    const { key } = run.assistants[0];
    const { pastAnswers } = (
      await call('GET', `${BASE}/${run.id}/assistants/${encodeURIComponent(key)}`)
    ).body;
    // By the name the field has in the app.
    assert.deepEqual(pastAnswers, [
      { question: 'City name: Ulm', answer: 'OLD', variables: { city_name: 'Ulm' } }
    ]);
    await importAll(run);
    env.script(t, [turn.text('NEW')]);
    await api.finished(await call('POST', `${BASE}/${run.id}/_compare`, { assistant: key }));
    const sent = env.model.requests[0].body;
    const { messages } = typeof sent === 'string' ? JSON.parse(sent) : sent;
    assert.equal(messages.at(-1).content, 'City name: Ulm\nDays:');
  });
});
