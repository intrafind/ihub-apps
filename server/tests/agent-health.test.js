// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which agents need attention and who hears of it (`agentProblems.js`,
 * `agentHealth.js`, `circleWatch.js`).
 *
 * Run: node --test server/tests/agent-health.test.js
 */
import fsSync from 'node:fs';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agent-health-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { getStorage, bootstrapStorage, shutdownStorageBootstrap } =
  await import('../storage/bootstrap.js');
const { PROVIDED_OWNER, getAgentRepository } =
  await import('../services/agents/AgentRepository.js');
const {
  AGENT_HEALTH_NAMESPACE,
  AgentHealth,
  AgentHealthSource,
  LEFT_BEHIND_MS,
  runningAgentRuns,
  watchAgentRuns
} = await import('../services/agents/agentHealth.js');
const { AGENT_ATTENTION_REASONS } = await import('../services/agents/agentToolIds.js');
const { GOAL_END_REASONS } = await import('../../shared/goalRuns.js');
const { applyFact, noFacts, problemsOf, silenceOf, PROBLEM_KINDS } =
  await import('../services/agents/agentProblems.js');
const { createCircleWatch, onCircling, watchForCircles } =
  await import('../services/agents/circleWatch.js');
const { agentHealthForAdmin } = await import('../services/agents/agentOverview.js');
const { DEFAULT_AGENT_SETTINGS } = await import('../services/agents/agentSettings.js');
const metrics = await import('../telemetry/metrics.js');
const { RunLog } = await import('../services/loop/RunLog.js');

const SETTINGS = DEFAULT_AGENT_SETTINGS.attention;
const ADA = { id: 'user-ada', name: 'Ada Lovelace' };
const BOB = 'user-bob';
const HOUR = 60 * 60_000;
const START = Date.parse('2026-12-01T08:00:00.000Z');

let now = START;
let told = [];
let summaries = new Map();
let health;

const iso = (ms = now) => new Date(ms).toISOString();
const newAgent = (owner = ADA, { shared = false } = {}) =>
  getAgentRepository()
    .create({
      owner,
      content: { name: 'Weekly report', goal: 'secret-goal', tools: {}, mode: 'free' },
      ...(owner === PROVIDED_OWNER ? { provided: { userSettableFields: [] } } : {})
    })
    .then(agent =>
      shared
        ? getAgentRepository()
            .setShares(agent.id, [{ type: 'user', id: BOB, permission: 'use' }], { actor: owner })
            .then(() => agent)
        : agent
    );

let runs = 0;
const ended = (status, extra = {}) => ({
  type: 'ended',
  runId: `run-${(runs += 1)}`,
  status,
  kind: 'chat',
  parentRunId: null,
  at: iso(),
  ...extra
});
const nothing = {
  tasks: async function* () {},
  running: async () => [],
  stateOf: async () => ({}),
  unattendedPause: async () => ({ paused: false })
};
const check = (sources = {}) =>
  health.check({ ...nothing, ...sources }).then(() => health.settled());
const kinds = async agentId => (await health.of(agentId)).map(problem => problem.kind);
const stored = agentId => getStorage().documents.get(AGENT_HEALTH_NAMESPACE, agentId);

before(async () => {
  fsSync.mkdirSync(path.join(baseDir, 'contents', 'config'), { recursive: true });
  await bootstrapStorage({ platform: { storage: { provider: 'filesystem' } } });
});

after(async () => {
  await shutdownStorageBootstrap();
  fsSync.rmSync(baseDir, { recursive: true, force: true });
});

beforeEach(async () => {
  now = START;
  told = [];
  summaries = new Map();
  health = new AgentHealth({
    summaries: () => ({ get: async id => summaries.get(id) || null }),
    settings: () => SETTINGS,
    notify: async notice => void told.push(notice),
    admins: () => ['user-admin'],
    now: () => now
  });
  const { documents } = getStorage();
  for (const doc of (await documents.list(AGENT_HEALTH_NAMESPACE)).items) {
    await documents.delete(AGENT_HEALTH_NAMESPACE, doc.key);
  }
});

describe('what is a problem', () => {
  const after = (...events) => events.reduce(applyFact, noFacts());
  const problems = (facts, at = now) => problemsOf(facts, SETTINGS, at);

  it('three failed runs in a row, not two, and not one a person stopped', () => {
    const fail = () => ended('error', { failureCode: 'TOOL_ERROR' });
    assert.deepEqual(problems(after(fail(), fail(), ended('aborted'))), []);
    const [failing] = problems(after(fail(), ended('aborted'), fail(), fail()));
    assert.equal(failing.kind, 'failing');
    assert.equal(failing.cause, 'tool');
    assert.equal(failing.count, 3);
    assert.deepEqual(problems(after(fail(), fail(), fail(), ended('completed'))), []);
  });

  it('a run that reached its limit failed; a sub-agent and a small model call do not count', () => {
    const limit = () => ended('budget_exhausted');
    assert.equal(problems(after(limit(), limit(), limit()))[0].cause, 'limit');
    const child = () => ended('error', { parentRunId: 'run-parent' });
    const utility = () => ended('error', { kind: 'utility' });
    assert.deepEqual(problems(after(child(), child(), child(), utility(), utility())), []);
  });

  it('a wait of four hours, and none before', () => {
    const facts = after({ type: 'waits', runId: 'run-w', at: iso() });
    assert.deepEqual(problems(facts, now + 3.9 * HOUR), []);
    const [waiting] = problems(facts, now + 4 * HOUR);
    assert.equal(waiting.kind, 'waiting');
    assert.equal(waiting.runId, 'run-w');
    assert.deepEqual(
      problems(applyFact(facts, { type: 'resumed', runId: 'run-w' }), now + 9e9),
      []
    );
  });

  it('an end the agent named, which the end of the same run does not clear', () => {
    const run = ended('completed');
    const named = {
      type: 'blocked',
      runId: run.runId,
      endState: 'blocked',
      reason: 'missing_access',
      at: iso()
    };
    for (const facts of [after(run, named), after(named, run)]) {
      assert.equal(problems(facts)[0].cause, 'missing_access');
      assert.deepEqual(problems(applyFact(facts, ended('completed'))), []);
    }
  });

  it('a run in circles, until a run ends well', () => {
    const facts = after({ type: 'circling', runId: 'run-c', cause: 'same_call', at: iso() });
    assert.equal(problems(facts)[0].kind, 'circling');
    assert.equal(problems(applyFact(facts, ended('error')))[0].kind, 'circling');
    assert.deepEqual(problems(applyFact(facts, ended('completed'))), []);
  });

  it('a task iHub put on hold or did not start, not one a person paused', () => {
    const paused = code => ({ status: 'paused', statusReason: { code, at: iso() } });
    assert.equal(silenceOf(paused('INTEGRATION_AUTH_REQUIRED'), now).cause, 'sign_in_needed');
    assert.equal(silenceOf(paused('APP_NOT_AVAILABLE'), now).cause, 'task_on_hold');
    assert.equal(silenceOf(paused('PAUSED_BY_OWNER'), now), null);
    assert.equal(silenceOf(paused('PAUSED_BY_ADMIN'), now), null);
    const planned = { status: 'active', nextRunAt: iso() };
    assert.equal(silenceOf(planned, now + 10 * 60_000), null);
    assert.equal(silenceOf(planned, now + HOUR).cause, 'not_started');
    assert.equal(silenceOf(planned, now + HOUR, { unattendedPaused: true }), null);
    assert.equal(silenceOf({ ...planned, activeRun: { id: 'r' } }, now + HOUR), null);
  });

  it('0 switches a check off', () => {
    const off = { ...SETTINGS, waitingHours: 0, failedRuns: 0 };
    const facts = after({ type: 'waits', runId: 'w', at: iso() }, ended('error'));
    assert.deepEqual(problemsOf(facts, off, now + 100 * HOUR), []);
  });
});

describe('going in circles', () => {
  const watch = (options = {}) =>
    createCircleWatch({ sameCallTimes: 5, maxRounds: 50, ...options });

  it('finds the fifth call with the same arguments, in any order of their keys', () => {
    const run = watch();
    const call = (round, args) => run.note({ toolId: 'search', args, result: `r${round}`, round });
    for (let round = 0; round < 4; round += 1) assert.equal(call(round, { a: 1, b: 2 }), null);
    assert.equal(call(4, { b: 2, a: 1 }), 'same_call');
    assert.equal(call(5, { a: 1, b: 2 }), null, 'said once');
  });

  it('finds half of the rounds without a new result', () => {
    const run = watch({ maxRounds: 20 });
    const found = [];
    for (let round = 0; round < 12; round += 1) {
      found.push(run.note({ toolId: 'search', args: { q: round }, result: 'nothing', round }));
    }
    assert.equal(found.indexOf('no_new_result'), 10);
  });

  it('leaves a long, healthy run alone', () => {
    const run = watch({ maxRounds: 200 });
    for (let round = 0; round < 200; round += 1) {
      const read = { toolId: 'read', args: { page: round }, result: `page ${round}`, round };
      const write = { toolId: 'crm', args: { id: round }, result: 'ok', round, acted: true };
      assert.equal(run.note(round % 2 ? read : write), null);
    }
    const writes = watch({ maxRounds: 20 });
    for (let round = 0; round < 20; round += 1) {
      const call = { toolId: 'crm', args: { id: round }, result: 'ok', round, acted: true };
      assert.equal(writes.note(call), null);
    }
  });

  it('tells of a run of an agent only, and keeps no argument', () => {
    const found = [];
    const stop = onCircling(event => found.push(event));
    const agentId = `agt_${'a'.repeat(32)}`;
    for (const refs of [{ appId: 'chat' }, { agentId }]) {
      const ctx = { runId: 'run-x', refs, policies: { budgets: { maxToolRounds: 50 } } };
      for (let round = 0; round < 6; round += 1) {
        watchForCircles(ctx, { toolId: 'search', args: { q: 'private' }, result: 'r', round });
      }
    }
    stop();
    assert.deepEqual(found, [{ runId: 'run-x', agentId, cause: 'same_call' }]);
  });
});

describe('what is kept and who is told', () => {
  it('ten failed runs make one notice to the owner, and a run that works ends it', async () => {
    const agent = await newAgent();
    for (let i = 0; i < 10; i += 1) await health.note(agent.id, ended('error'));
    assert.equal(told.length, 1);
    assert.deepEqual(told[0].recipients, [ADA.id]);
    assert.equal(told[0].problem.kind, 'failing');
    assert.equal(told[0].link, `/agents/${agent.id}`);
    assert.deepEqual(await kinds(agent.id), ['failing']);
    await health.note(agent.id, ended('completed'));
    assert.deepEqual(await kinds(agent.id), []);
    assert.equal(await stored(agent.id), null, 'nothing is kept of a healthy agent');
    for (let i = 0; i < 3; i += 1) await health.note(agent.id, ended('error'));
    assert.equal(told.length, 2, 'a new problem is told again');
  });

  it('counts events at the same time one after the other', async () => {
    const agent = await newAgent();
    await Promise.all([1, 2, 3].map(() => health.note(agent.id, ended('error'))));
    assert.equal((await health.of(agent.id))[0].count, 3);
    assert.equal(told.length, 1);
  });

  it('tells administrators at once of a provided agent', async () => {
    const agent = await newAgent(PROVIDED_OWNER);
    for (let i = 0; i < 4; i += 1) await health.note(agent.id, ended('error'));
    assert.equal(told.length, 1);
    assert.deepEqual(told[0].recipients, ['user-admin']);
    assert.equal(told[0].link, `/admin/agents/${agent.id}`);
  });

  it('tells administrators of a shared agent after a day, once, and never of a private one', async () => {
    const shared = await newAgent(ADA, { shared: true });
    const own = await newAgent();
    for (const { id } of [shared, own]) {
      for (let i = 0; i < 3; i += 1) await health.note(id, ended('error'));
    }
    told = [];
    now += 23 * HOUR;
    await check();
    assert.equal(told.length, 0);
    now += 2 * HOUR;
    await check();
    await check();
    assert.deepEqual(
      told.map(({ agent, recipients }) => [agent.id, recipients]),
      [[shared.id, ['user-admin']]]
    );
  });

  it('tells the person a run asked, with their chat, each run once', async () => {
    const agent = await newAgent(ADA, { shared: true });
    const wait = (runId, person, extra = {}) => {
      summaries.set(runId, {
        ownerId: person,
        status: 'paused',
        refs: { chatId: `chat-${runId}` },
        ...extra
      });
      return health.note(agent.id, { type: 'waits', runId, at: iso() });
    };
    await wait('w1', BOB);
    now += 5 * HOUR;
    await check();
    await wait('w2', 'psn_123', { identityMode: 'pseudonymized' });
    now += 5 * HOUR;
    await check();
    assert.deepEqual(
      told.map(({ recipients, link }) => [recipients, link]),
      [
        [[BOB], `/agents/${agent.id}/chats/chat-w1`],
        [[ADA.id], `/agents/${agent.id}/chats/chat-w2`]
      ]
    );
    // Answered on another worker, and one left behind for a week.
    summaries.set('w1', { status: 'completed' });
    await check();
    assert.equal((await health.of(agent.id))[0].count, 1);
    now += LEFT_BEHIND_MS;
    await check();
    assert.deepEqual(await kinds(agent.id), []);
  });

  it('does not tell an owner twice of a run that ended blocked', async () => {
    const agent = await newAgent();
    const blocked = { type: 'blocked', runId: 'b', endState: 'blocked', reason: 'missing_access' };
    await health.note(agent.id, { ...blocked, ownerTold: true, at: iso() });
    assert.equal(told.length, 0);
    assert.deepEqual(await kinds(agent.id), ['blocked']);
    await health.note(agent.id, { ...blocked, reason: 'tool_failed', at: iso() });
    assert.equal(told.length, 1);
  });

  it('finds a run without a sign of life and a silent task in the regular pass', async () => {
    const agent = await newAgent();
    const quiet = await newAgent();
    const sources = {
      running: async () => [{ runId: 'run-s', agentId: agent.id }],
      stateOf: async () => ({ stalled: true }),
      tasks: async function* () {
        yield { id: 't0', status: 'active', nextRunAt: iso(now - HOUR) };
        yield { id: 't1', agentId: quiet.id, status: 'active', nextRunAt: iso(now - HOUR) };
      }
    };
    await check(sources);
    assert.deepEqual(await kinds(agent.id), ['not_moving']);
    assert.deepEqual(await kinds(quiet.id), ['silent']);
    assert.deepEqual(told.map(notice => notice.recipients).sort(), [[ADA.id], ['user-admin']]);
    await check(sources);
    assert.equal(told.length, 2);
    await check();
    assert.equal(await stored(agent.id), null);
    assert.equal(await stored(quiet.id), null);
  });

  it('leaves out the pass at the start of the scheduler, when missed runs only start', async () => {
    let checks = 0;
    const source = new AgentHealthSource({ health: { check: async () => (checks += 1) } });
    const features = configCache.getFeatures;
    configCache.getFeatures = () => ({ agents: true });
    try {
      await source.rebuild({ reason: 'owner' });
      assert.equal(checks, 0);
      await source.rebuild({ reason: 'periodic' });
      assert.equal(checks, 1);
    } finally {
      configCache.getFeatures = features;
    }
  });

  it('goes with its agent, and a late event does not bring it back', async () => {
    const agent = await newAgent();
    await health.note(agent.id, ended('error'));
    assert.ok(await stored(agent.id));
    await getAgentRepository().delete(agent.id);
    assert.equal(await stored(agent.id), null);
    await health.note(agent.id, ended('error'));
    assert.equal(await stored(agent.id), null);
  });
});

describe('where it hears of runs', () => {
  it('from the run ledger: ends, waits and runs that go on', async () => {
    const agent = await newAgent();
    const { getAgentHealth } = await import('../services/agents/agentHealth.js');
    const features = configCache.getFeatures;
    configCache.getFeatures = () => ({ agents: true });
    const log = new RunLog({ getPlatform: () => ({}), getFeatures: () => ({}) });
    log._forceEnabled = false;
    const stop = watchAgentRuns(log);
    try {
      const start = async (refs = { agentId: agent.id }) =>
        (await log.startRun({ kind: 'chat', user: { id: 'user-ada' }, refs })).runId;
      for (let i = 0; i < 3; i += 1) {
        log.endRun(await start(), { status: 'error', error: { code: 'LLM_ERROR', message: 'x' } });
      }
      log.endRun(await start({ appId: 'chat' }), { status: 'error' });
      const waiting = await start();
      log.append(waiting, 'run/paused', { reason: 'interaction' });
      await getAgentHealth().settled();
      const { data } = await stored(agent.id);
      assert.equal(data.facts.failures.count, 3);
      assert.equal(data.facts.failures.category, 'model');
      assert.deepEqual(Object.keys(data.facts.waiting), [waiting]);
      log.append(waiting, 'run/resumed', {});
      log.endRun(waiting, { status: 'completed' });
      await getAgentHealth().settled();
      assert.equal(await stored(agent.id), null);
    } finally {
      stop();
      configCache.getFeatures = features;
    }
  });

  it('from the queue: running runs of agents, without the runs they started', async () => {
    const entries = [
      { runId: 'a', state: 'running', agentId: 'agt_1' },
      { runId: 'b', state: 'queued', agentId: 'agt_1' },
      { runId: 'c', state: 'running', agentId: 'agt_1', parentRunId: 'a' },
      { runId: 'd', state: 'running' }
    ];
    const admission = { snapshot: async () => ({ quotas: [{ entries }], pools: [] }) };
    assert.deepEqual(await runningAgentRuns({ admission }), [{ runId: 'a', agentId: 'agt_1' }]);
  });
});

describe('what administrators see', () => {
  it('names shared and provided agents, and only counts private ones', async () => {
    const shared = await newAgent(ADA, { shared: true });
    const own = await newAgent();
    const provided = await newAgent(PROVIDED_OWNER);
    for (const { id } of [shared, own, provided]) {
      for (let i = 0; i < 3; i += 1) await health.note(id, ended('error'));
    }
    const answer = await agentHealthForAdmin({ health, running: async () => [{}, {}] });
    assert.deepEqual(
      new Map(answer.items.map(item => [item.agent.id, item.solver])),
      new Map([
        [shared.id, 'owner'],
        [provided.id, 'administrators']
      ])
    );
    assert.equal(answer.figures.needAttention, 2);
    assert.equal(answer.figures.privateWithProblem, 1);
    assert.equal(answer.figures.running, 2);
    assert.equal(answer.nextCursor, null);
    const text = JSON.stringify(answer);
    assert.ok(!text.includes('secret-goal'));
    assert.ok(!text.includes(own.id));
  });
});

describe('the words for a cause', () => {
  it('exist in both languages for every reason a run can end blocked with', async () => {
    const reasons = [...AGENT_ATTENTION_REASONS, ...GOAL_END_REASONS];
    for (const language of ['en', 'de']) {
      const file = new URL(`../../shared/i18n/${language}.json`, import.meta.url);
      const { causes } = JSON.parse(await fs.readFile(file, 'utf8')).admin.agents.attention;
      assert.deepEqual(
        reasons.filter(reason => !causes[reason]),
        [],
        language
      );
    }
  });
});

describe('metrics', () => {
  it('uses the same closed set of kinds and lists its labels', () => {
    assert.deepEqual([...metrics.AGENT_PROBLEM_KINDS].sort(), [...PROBLEM_KINDS].sort());
    for (const label of ['ihub.agent_problem.kind', 'ihub.agent_wait.state']) {
      assert.ok(metrics.METRIC_LABEL_KEYS.includes(label));
    }
  });
});
