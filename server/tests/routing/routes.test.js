// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Automatic model routing, step 4: routes and the judge (concept
 * `concepts/auto-model-routing-2026-12/`, "How a turn is routed", issue #2900).
 *
 * Pinned here: the schema takes routes, a default route and the judge, and
 * refuses a duplicate or reserved route id, an unsafe pattern and a judge
 * without a model; the first matching pattern wins and a pattern that runs out
 * of time counts as no match; examples that a pattern sends elsewhere are
 * reported; a route orders the eligible models but never reaches one below the
 * level; the default route never moves a chat, a pattern or judge route moves
 * it only to a model on its list; the judge must be cleared for the highest
 * level, answers with a route id or `other`, and a slow or failing judge means
 * the default route; the decision, the stream frame and the router entry carry
 * the route without the model id; and the answer names the route.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { modelRoutingConfigSchema } from '../../validators/modelRoutingConfigSchema.js';
import { decideRoute } from '../../services/routing/decide.js';
import {
  askJudge,
  buildJudgeMessages,
  chooseRoute,
  crossCheckExamples,
  judgeModelOf,
  matchPatternRoute,
  parseJudgeAnswer
} from '../../services/routing/routes.js';
import {
  judgeChatTurn,
  lastRouteOf,
  publicRouterEntry,
  routeChatTurn
} from '../../services/routing/routeTurn.js';
import { publicRouting } from '../../services/run/hosts/ChatHost.js';
import { turnRequestOfStored, turnSnapshotOf } from '../../services/chat/chatTurnJob.js';
import { runStartedData } from '../../services/loop/contracts/sseV2.js';
import llmClient from '../../services/loop/LLMClient.js';
import logger from '../../utils/logger.js';
import { LLMError, LLM_ERROR_CODES } from '../../services/loop/contracts/errors.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shipped = JSON.parse(
  fs.readFileSync(path.join(here, '../../defaults/config/modelRouting.json'), 'utf8')
);

const CODE = {
  id: 'code',
  name: { en: 'Programming', de: 'Programmierung' },
  description: { en: 'Writing, reviewing or debugging code, scripts or SQL.' },
  examples: ['Why does this Java code throw a NullPointerException?', 'Write a SQL query'],
  patterns: ['\\bsql\\b', 'stack ?trace'],
  models: ['coder', 'cloud']
};
const LEGAL = {
  id: 'legal',
  name: { en: 'Contracts' },
  description: { en: 'Reading or drafting contracts.' },
  examples: ['Check this NDA'],
  patterns: ['\\bnda\\b'],
  models: ['lawyer']
};

/** The shipped rules in route mode with routes, and overrides of the router. */
function policy(router = {}) {
  return modelRoutingConfigSchema.parse({
    ...shipped,
    mode: 'route',
    router: { routes: [CODE, LEGAL], ...router }
  });
}

const models = [
  { id: 'cloud', enabled: true, supportsTools: 'auto' },
  { id: 'coder', enabled: true, dataHandling: { maxSensitivity: 'internal' } },
  { id: 'lawyer', enabled: true, dataHandling: { maxSensitivity: 'confidential' } },
  { id: 'onprem', enabled: true, dataHandling: { maxSensitivity: 'confidential' } },
  { id: 'judge', enabled: true, dataHandling: { maxSensitivity: 'strictly-confidential' } }
];

const ask = text => [{ role: 'user', content: text }];

afterEach(() => mock.restoreAll());

describe('routes: the policy file', () => {
  it('takes routes, a default route and the judge', () => {
    const parsed = policy({
      defaultRoute: { models: ['cloud'] },
      judge: { enabled: true, modelId: 'judge' }
    });
    assert.equal(parsed.router.routes.length, 2);
    assert.deepEqual(parsed.router.routes[0].models, ['coder', 'cloud']);
    assert.deepEqual(parsed.router.defaultRoute, { models: ['cloud'] });
    assert.deepEqual(parsed.router.judge, { enabled: true, modelId: 'judge', timeoutMs: 800 });
    const plain = modelRoutingConfigSchema.parse(shipped);
    assert.deepEqual(plain.router.routes, []);
    assert.equal(plain.router.judge.enabled, false);
  });

  it('refuses a duplicate or reserved route id, an unsafe pattern and a judge without a model', () => {
    const refused = router =>
      modelRoutingConfigSchema.safeParse({ ...shipped, mode: 'route', router }).success === false;
    assert.ok(refused({ routes: [CODE, { ...LEGAL, id: 'code' }] }));
    assert.ok(refused({ routes: [{ ...LEGAL, id: 'other' }] }));
    assert.ok(refused({ routes: [{ ...LEGAL, patterns: ['(a+)+$'] }] }));
    assert.ok(refused({ routes: [{ ...LEGAL, patterns: ['(unclosed'] }] }));
    assert.ok(refused({ routes: [{ ...LEGAL, models: [] }] }));
    assert.ok(refused({ routes: [CODE], judge: { enabled: true } }));
    assert.ok(refused({ routes: [{ ...CODE, color: 'red' }] }));
  });
});

describe('routes: patterns', () => {
  it('picks the first route with a matching pattern, on the last user message', () => {
    const p = policy();
    assert.equal(matchPatternRoute(p, ask('Write SQL for the orders table'))?.id, 'code');
    assert.equal(matchPatternRoute(p, ask('Please check this NDA'))?.id, 'legal');
    assert.equal(matchPatternRoute(p, ask('Plan my week')), null);
    const earlier = [...ask('Write SQL'), { role: 'assistant', content: 'Done' }, ...ask('Thanks')];
    assert.equal(matchPatternRoute(p, earlier), null, 'only the last message counts');
  });

  it('counts a pattern that runs out of time as no match', () => {
    // Shapes the save-time check lets through can still backtrack; the runner stops them.
    const slow = { ...LEGAL, id: 'slow', patterns: ['^(\\w|\\w\\w)*$'] };
    const p = policy({ routes: [slow, CODE] });
    const warn = mock.method(logger, 'warn', () => {});
    const started = Date.now();
    assert.equal(matchPatternRoute(p, ask(`${'a'.repeat(40)}! sql`))?.id, 'code');
    assert.ok(Date.now() - started < 2000, 'stopped, not run to the end');
    assert.equal(warn.mock.calls[0].arguments[1].error, 'GUARDRAIL_TIMEOUT');
  });

  it('reports examples that a pattern sends to another route', () => {
    const p = policy({
      routes: [CODE, { ...LEGAL, examples: ['Check this NDA', 'Is the SQL clause in the NDA ok?'] }]
    });
    assert.deepEqual(crossCheckExamples(p), [
      { routeId: 'legal', example: 1, matchedRouteId: 'code' }
    ]);
  });
});

describe('routes: the pick', () => {
  const levels = policy().levels;
  const candidates = models.filter(model => model.id !== 'judge');

  it('prefers the first eligible model on the route, never one below the level', () => {
    const route = { source: 'pattern', models: CODE.models };
    assert.equal(
      decideRoute({ levels, level: 'public', candidates, route }).modelId,
      'coder',
      'the first model of the route'
    );
    // `coder` is cleared up to internal, `cloud` not at all: the route has no eligible model.
    const confidential = decideRoute({ levels, level: 'confidential', candidates, route });
    assert.ok(['lawyer', 'onprem'].includes(confidential.modelId));
    assert.notEqual(confidential.fromRoute, true, 'the route did not pick this model');
  });

  it('says whether the model came from the route list', () => {
    const base = { levels, level: 'public', candidates };
    const route = { source: 'pattern', models: CODE.models };
    assert.equal(decideRoute({ ...base, route }).fromRoute, true);
    assert.equal(
      decideRoute({ ...base, route, lastModelId: 'cloud' }).fromRoute,
      true,
      'kept, on the list'
    );
    const keptOff = decideRoute({
      ...base,
      lastModelId: 'onprem',
      route: { source: 'pattern', models: ['missing'] }
    });
    assert.deepEqual([keptOff.modelId, keptOff.fromRoute], ['onprem', false]);
    assert.notEqual(decideRoute({ ...base, route: null }).fromRoute, true);
  });

  it('never moves a chat on the default route; a pattern route moves it to a model on its list', () => {
    const base = { levels, level: 'public', candidates, lastModelId: 'onprem' };
    const kept = decideRoute({ ...base, route: { source: 'default', models: ['cloud'] } });
    assert.deepEqual([kept.modelId, kept.sticky], ['onprem', true]);
    const moved = decideRoute({ ...base, route: { source: 'pattern', models: CODE.models } });
    assert.deepEqual([moved.modelId, moved.sticky], ['coder', false]);
    const stays = decideRoute({
      ...base,
      lastModelId: 'cloud',
      route: { source: 'judge', models: CODE.models }
    });
    assert.deepEqual([stays.modelId, stays.sticky], ['cloud', true], 'already on the list');
    const noneEligible = decideRoute({
      ...base,
      route: { source: 'pattern', models: ['missing'] }
    });
    assert.deepEqual([noneEligible.modelId, noneEligible.sticky], ['onprem', true]);
  });

  it('takes the default route models for a first turn', () => {
    const picked = decideRoute({
      levels,
      level: 'public',
      candidates,
      route: { source: 'default', models: ['onprem'] }
    });
    assert.equal(picked.modelId, 'onprem');
  });

  it('chooses a pattern, else the judge, else the default route', () => {
    const p = policy({ defaultRoute: { models: ['cloud'] } });
    assert.deepEqual(chooseRoute(p, ask('a stack trace'), { routeId: 'legal' }), {
      id: 'code',
      source: 'pattern',
      models: CODE.models
    });
    assert.equal(chooseRoute(p, ask('hm'), { routeId: 'legal', status: 'ok' }).source, 'judge');
    assert.deepEqual(chooseRoute(p, ask('hm'), { routeId: null, status: 'timeout' }), {
      id: null,
      source: 'default',
      models: ['cloud']
    });
  });
});

describe('routes: the judge', () => {
  it('is asked only with a model cleared for the highest level', () => {
    assert.equal(
      judgeModelOf(policy({ judge: { enabled: true, modelId: 'judge' } }), models).id,
      'judge'
    );
    assert.equal(
      judgeModelOf(policy({ judge: { enabled: true, modelId: 'onprem' } }), models),
      null
    );
    assert.equal(
      judgeModelOf(policy({ judge: { enabled: false, modelId: 'judge' } }), models),
      null
    );
    assert.equal(judgeModelOf(policy({ judge: { enabled: true, modelId: 'gone' } }), models), null);
  });

  it('reads the routes and at most the last three messages of the person, cut from the middle', () => {
    const p = policy();
    const long = 'x'.repeat(6000);
    const history = ['one', 'two', 'three', long].flatMap(text => [
      ...ask(text),
      { role: 'assistant', content: 'answer' }
    ]);
    const [system, user] = buildJudgeMessages(p, history, 'legal');
    assert.match(system.content, /- code: Writing, reviewing/);
    assert.match(system.content, /Write a SQL query/);
    assert.match(system.content, /on the route legal/);
    assert.ok(!user.content.includes('one'), 'the first message is left out');
    assert.ok(user.content.length <= 4000);
    assert.ok(!user.content.includes('answer'), 'answers are not sent');
  });

  it('understands a route id, JSON or anything else as other', () => {
    const routes = [CODE, LEGAL];
    assert.equal(parseJudgeAnswer('code', routes), 'code');
    assert.equal(parseJudgeAnswer(' "Legal". ', routes), 'legal');
    assert.equal(parseJudgeAnswer('{"route":"code"}', routes), 'code');
    assert.equal(parseJudgeAnswer('cooking', routes), 'other');
    assert.equal(parseJudgeAnswer(null, routes), 'other');
  });

  it('answers with a route, other, or no route when it is slow or failing', async () => {
    const p = policy({ judge: { enabled: true, modelId: 'judge', timeoutMs: 500 } });
    const calls = [];
    const answers = [
      'legal',
      'none of them',
      new LLMError('slow', { code: LLM_ERROR_CODES.TIMEOUT })
    ];
    mock.method(llmClient, 'complete', async params => {
      calls.push(params);
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return { content: next };
    });
    const input = { policy: p, models, messages: ask('Can you look at this?') };
    assert.deepEqual(await askJudge(input), { routeId: 'legal', status: 'ok' });
    assert.deepEqual(await askJudge(input), { routeId: null, status: 'other' });
    assert.deepEqual(await askJudge(input), { routeId: null, status: 'timeout' });
    assert.equal(calls[0].model.id, 'judge');
    assert.equal(calls[0].retries, 0);
    assert.equal(calls[0].timeoutMs, 500);
    assert.equal(calls[0].contentLevel, 'strictly-confidential');
  });

  it('is not asked when a pattern decides or it is off', async () => {
    const complete = mock.method(llmClient, 'complete', async () => ({ content: 'legal' }));
    const on = policy({ judge: { enabled: true, modelId: 'judge' } });
    assert.equal(await judgeChatTurn({ policy: on, models, messages: ask('SQL please') }), null);
    assert.equal(await judgeChatTurn({ policy: policy(), models, messages: ask('hm') }), null);
    assert.equal(complete.mock.callCount(), 0);
    const skipped = await judgeChatTurn({
      policy: policy({ judge: { enabled: true, modelId: 'onprem' } }),
      models,
      messages: ask('hm')
    });
    assert.deepEqual(skipped, { routeId: null, status: 'skipped' });
    assert.equal(complete.mock.callCount(), 0);
    // No routes: nothing to judge, and no `skipped` that points at the judge model.
    const noRoutes = await judgeChatTurn({
      policy: policy({ routes: [], judge: { enabled: true, modelId: 'judge' } }),
      models,
      messages: ask('hm')
    });
    assert.equal(noRoutes, null);
    assert.equal(complete.mock.callCount(), 0);
  });

  it('gets the chat route so far as a hint', () => {
    const history = [
      ...ask('SQL'),
      { role: 'assistant', content: 'a', routing: { route: { id: 'code', source: 'pattern' } } }
    ];
    assert.equal(lastRouteOf(history), 'code');
    assert.equal(lastRouteOf([...ask('hi'), { role: 'assistant', content: 'a' }]), null);
  });
});

describe('routes: what the turn records and shows', () => {
  it('records the route and the judge result in the decision and the stream frame', () => {
    const p = policy();
    const routed = routeChatTurn({
      policy: p,
      models,
      messages: ask('Explain this stack trace'),
      judge: null
    });
    assert.equal(routed.decision.modelId, 'coder');
    assert.deepEqual(routed.decision.route, { id: 'code', source: 'pattern' });
    assert.equal(routed.decision.judge, undefined);
    const judged = routeChatTurn({
      policy: p,
      models,
      messages: ask('Look at this'),
      judge: { routeId: 'legal', status: 'ok' }
    });
    assert.equal(judged.decision.modelId, 'lawyer');
    assert.equal(judged.decision.judge, 'ok');
    const sent = publicRouting(judged.decision);
    assert.equal(sent.modelId, undefined);
    assert.deepEqual(sent.route, { id: 'legal', source: 'judge' });
    const frame = runStartedData.parse({ kind: 'chat', routing: sent });
    assert.deepEqual(frame.routing.route, { id: 'legal', source: 'judge' });
    assert.equal(
      publicRouting({ level: 'public', route: { id: 5, source: 'x' } }).route,
      undefined
    );
  });

  it('keeps the route and the judge result for a rebuilt turn', () => {
    const decision = {
      router: 'auto',
      modelId: 'lawyer',
      level: 'public',
      because: null,
      kinds: [],
      sticky: false,
      route: { id: 'legal', source: 'judge' },
      judge: 'ok'
    };
    const snapshot = turnSnapshotOf({ routing: decision, requestOptions: {}, language: 'en' });
    assert.deepEqual(snapshot.routing, decision);
    const request = turnRequestOfStored({
      recipe: { chatId: 'c', appId: 'a' },
      question: { id: 'q', content: 'x', turn: snapshot },
      chat: {},
      user: { id: 'u' }
    });
    assert.deepEqual(request.storedRouting, decision);
  });

  it('names the routes in the router entry', () => {
    const entry = publicRouterEntry(policy(), models);
    assert.deepEqual(entry.routes, [
      { id: 'code', name: CODE.name },
      { id: 'legal', name: LEGAL.name }
    ]);
  });
});
