// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the agents did in a period (`agentActivity.js`), from the usage records
 * of their calls and runs (`agentRunCount.js`): the same total as the usage
 * reports, and no private agent told apart.
 *
 * Run: node --test server/tests/agent-activity.test.js
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agent-activity-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { PROVIDED_OWNER, getAgentRepository } =
  await import('../services/agents/AgentRepository.js');
const { agentActivity, nearestLimit } = await import('../services/agents/agentActivity.js');
const { countRejectedApprovals, countRunEnd, endOfRun } =
  await import('../services/agents/agentRunCount.js');
const { watchAgentRuns } = await import('../services/agents/agentHealth.js');
const { rememberRunEnd } = await import('../services/agents/agentRunEnd.js');
const { RunLog } = await import('../services/loop/RunLog.js');
const { getRunSummaryRepository } = await import('../services/runtime/RunSummaryRepository.js');
const { recordFeedback, recordLlmCall } = await import('../services/usage/usageRecorder.js');
const { clearUsageQueryCache, getUsageBreakdown } = await import('../services/usage/usageQuery.js');
const { queryCalls } = await import('../services/usage/callLog.js');
const { flushQueue, listEventDays, readDayEvents, eventFileFor } =
  await import('../services/UsageEventLog.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace' };
const RANGE = { range: 'today' };
const SECRET = 'Search for another job';

let platform;
const agents = {};

const newAgent = (owner, name, extra = {}) =>
  getAgentRepository().create({
    owner,
    content: { name, goal: 'goal', tools: {}, mode: 'free' },
    ...(owner === PROVIDED_OWNER ? { provided: { userSettableFields: [] } } : {}),
    ...extra
  });

const call = (agentId, tokens, extra = {}) =>
  recordLlmCall({
    surface: 'chat',
    user: { id: ADA.id, groups: [] },
    modelId: 'm1',
    provider: 'openai',
    usage: { promptTokens: tokens, completionTokens: 0, source: 'provider' },
    outcome: 'ok',
    agentId,
    ...extra
  });
const run = (agentId, status = 'completed', named = null, extra = {}) =>
  countRunEnd(
    { agentId, kind: 'chat', parentRunId: null, status, at: new Date().toISOString(), ...extra },
    named
  );
const activity = options => {
  clearUsageQueryCache();
  return agentActivity(RANGE, options);
};
const records = async () => {
  await flushQueue();
  return (await Promise.all((await listEventDays()).map(readDayEvents))).flat();
};
/** Until `count` ends of runs are recorded, then a moment more for one too many. */
const settle = async count => {
  for (let tries = 0; tries < 200 && (await records()).length < count; tries++) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  await new Promise(resolve => setTimeout(resolve, 50));
};

before(async () => {
  fsSync.mkdirSync(path.join(baseDir, 'contents', 'config'), { recursive: true });
  await bootstrapStorage({ platform: { storage: { provider: 'filesystem' } } });
  configCache.getPlatform = () => platform;
  configCache.getFeatures = () => ({ agents: true, ...platform.features });
  configCache.getModels = () => ({
    data: [
      { id: 'm1', name: { en: 'Model One' }, enabled: true },
      { id: 'm2', name: { en: 'Model Two' }, enabled: true }
    ]
  });
  agents.provided = (await newAgent(PROVIDED_OWNER, 'Contract check')).id;
  agents.shared = (await newAgent(ADA, 'Weekly report')).id;
  await getAgentRepository().setShares(
    agents.shared,
    [{ type: 'user', id: 'user-bob', permission: 'use' }],
    { actor: ADA }
  );
  agents.mine = (await newAgent(ADA, SECRET)).id;
  agents.other = (await newAgent({ id: 'user-bob', name: 'Bob' }, `${SECRET} too`)).id;
});

after(async () => {
  await shutdownStorageBootstrap();
  fsSync.rmSync(baseDir, { recursive: true, force: true });
});

beforeEach(async () => {
  platform = { features: { usageTracking: true } };
  await flushQueue();
  fsSync.rmSync(path.dirname(eventFileFor('2026-01-01')), { recursive: true, force: true });
  clearUsageQueryCache();
});

describe('how a run ended', () => {
  it('is what the agent named, unless the run says otherwise', () => {
    assert.equal(endOfRun('completed', null), 'done');
    assert.equal(endOfRun('completed', { endState: 'done' }), 'done');
    assert.equal(endOfRun('completed', { endState: 'no_change' }), 'nothing');
    assert.equal(endOfRun('completed', { endState: 'blocked' }), 'person');
    assert.equal(endOfRun('completed', { endState: 'needs_attention' }), 'person');
    assert.equal(endOfRun('error', { endState: 'done' }), 'failed');
    assert.equal(endOfRun('budget_exhausted', null), 'failed');
    assert.equal(
      endOfRun('budget_exhausted', { endState: 'needs_attention', continues: true }),
      'continued'
    );
    assert.equal(endOfRun('aborted', { endState: 'done' }), 'stopped');
    assert.equal(endOfRun('paused', { endState: 'done' }), null);
  });

  it('is counted from the run ledger, once per run, without a person or a run id', async () => {
    const log = new RunLog({ getPlatform: () => ({}), getFeatures: () => ({}) });
    log._forceEnabled = false;
    const stop = watchAgentRuns(log);
    const start = (runId, extra = {}) =>
      log.startRun({
        runId,
        kind: 'chat',
        user: { id: ADA.id },
        refs: { agentId: agents.shared },
        ...extra
      });
    await start('run-a');
    rememberRunEnd('run-a', { endState: 'no_change', result: 'nothing' });
    log.endRun('run-a', {});
    await start('run-b');
    log.endRun('run-b', { status: 'error', error: { code: 'RATE_LIMITED', message: 'busy' } });
    await start('run-c', { parentRunId: 'run-a' });
    log.endRun('run-c', {});
    await start('run-d', { refs: {} });
    log.endRun('run-d', {});
    await settle(2);
    stop();
    const written = await records();
    assert.deepEqual(written.map(record => record.end).sort(), ['failed', 'nothing']);
    assert.deepEqual(Object.keys(written.find(record => record.end === 'failed')).sort(), [
      'agt',
      'end',
      'ts',
      'type',
      'v',
      'why'
    ]);
    const { runs, causes } = await activity();
    assert.equal(runs.total, 2);
    assert.deepEqual(causes, [{ category: 'model_unavailable', count: 1 }]);
  });
});

describe('the limit of an identity', () => {
  const bucket = (limit, percent, modelName = null) => ({
    window: 'day',
    limit,
    percent,
    modelName
  });

  it('is the window that fills up, not a model the identity may not call', () => {
    const blocked = bucket(0, 100, 'Preview');
    assert.equal(nearestLimit([blocked, bucket(1000, 40), bucket(500, 80, 'One')]).limit, 500);
    assert.equal(nearestLimit([blocked]), null);
    // Nothing at all may be used: that is the limit to show.
    assert.equal(nearestLimit([blocked, bucket(0, 100), bucket(1000, 40)]).modelName, null);
  });
});

for (const mode of ['pseudonymous', 'anonymous', 'identified']) {
  describe(`the activity with ${mode} tracking`, () => {
    beforeEach(async () => {
      platform.features.usageTrackingMode = mode;
      await call(agents.provided, 1000);
      await call(agents.provided, 500, { modelId: 'm2', backup: true });
      await call(agents.shared, 300);
      await call(agents.mine, 70);
      await call(agents.other, 7);
      await call('agt_00000000000000000000000000000000', 3);
      await call(null, 9000);
      await run(agents.provided);
      await run(agents.provided, 'error', null, { failureCode: 'FORBIDDEN' });
      await run(agents.shared, 'aborted');
      await run(agents.mine, 'completed', { endState: 'blocked' });
    });

    it('sums to the total, with one row for the agents that are not named', async () => {
      const answer = await activity();
      assert.deepEqual(
        answer.agents.map(row => [row.agent.name, row.agent.kind, row.tokens, row.runs]),
        [
          ['Contract check', 'provided', 1500, 2],
          ['Weekly report', 'shared', 300, 1],
          [null, 'private', 80, 1]
        ]
      );
      assert.equal(answer.tokens.total, 1880);
      assert.equal(
        answer.tokens.total,
        answer.agents.reduce((sum, row) => sum + row.tokens, 0)
      );
      assert.equal(
        answer.tokens.total,
        answer.models.reduce((sum, model) => sum + model.tokens, 0)
      );
      assert.equal(answer.runs.total, 4);
      assert.deepEqual(answer.runs.ends, {
        done: 1,
        nothing: 0,
        person: 1,
        failed: 1,
        stopped: 1,
        continued: 0
      });
      const drawn = answer.series.flatMap(point => Object.values(point.ends));
      assert.equal(
        drawn.reduce((a, b) => a + b, 0),
        4
      );
    });

    it('names no private agent, neither by name nor by id', async () => {
      const text = JSON.stringify([
        await activity(),
        await getUsageBreakdown({ ...RANGE, dimension: 'agent' })
      ]);
      assert.ok(!text.includes(SECRET));
      assert.ok(!text.includes(agents.mine) && !text.includes(agents.other));
      assert.ok(!/agt_[0-9a-f]{16}\b/.test(text), 'no fingerprint');
      assert.equal(await activity({ agentId: agents.mine }), null);
      await assert.rejects(queryCalls({ ...RANGE, agent: agents.mine }), { code: 'BAD_REQUEST' });
    });

    it('is the same in the usage reports and in the request log', async () => {
      const { rows } = await getUsageBreakdown({ ...RANGE, dimension: 'agent' });
      assert.deepEqual(
        rows.map(row => [row.key, row.name, row.totalTokens]),
        [
          [agents.provided, 'Contract check', 1500],
          [agents.shared, 'Weekly report', 300],
          ['private', null, 80]
        ]
      );
      const { items } = await queryCalls({ ...RANGE, agent: agents.provided });
      assert.deepEqual(items.map(item => item.pt).sort(), [1000, 500]);
    });

    it('sorts the agents of the usage reports by name, the unnamed last', async () => {
      const namesIn = async order => {
        const query = { ...RANGE, dimension: 'agent', sort: 'key', order };
        return (await getUsageBreakdown(query)).rows.map(row => row.name);
      };
      assert.deepEqual(await namesIn('asc'), ['Contract check', 'Weekly report', null]);
      assert.deepEqual(await namesIn('desc'), ['Weekly report', 'Contract check', null]);
    });

    it('has the models, the backup share and the tokens per run of one agent', async () => {
      const answer = await activity({ agentId: agents.provided });
      const [row] = answer.agents;
      assert.equal(answer.agents.length, 1);
      assert.deepEqual(
        row.models.map(model => model.name),
        ['Model One', 'Model Two']
      );
      assert.equal(row.backupShare, 0.5);
      assert.equal(row.tokensPerRun, 750);
      assert.equal(answer.runs.total, 2);
      assert.deepEqual(answer.causes, [{ category: 'no_access', count: 1 }]);
    });
  });
}

describe('what people think of it', () => {
  it('refused approvals, stopped runs and bad ratings', async () => {
    await getRunSummaryRepository().put({
      runId: 'run-asked',
      kind: 'chat',
      ownerId: ADA.id,
      refs: { agentId: agents.shared },
      status: 'running',
      startedAt: new Date().toISOString()
    });
    const interactions = new EventEmitter();
    countRejectedApprovals(interactions);
    const answer = (decision, kind = 'approval') =>
      interactions.emit('answered', { kind, runId: 'run-asked', answer: { decision } });
    answer('reject');
    answer('approve');
    answer('reject', 'question');
    await settle(1);
    await run(agents.shared, 'aborted');
    for (const [messageId, rating] of [
      ['m1', 1],
      ['m2', 5]
    ]) {
      await recordFeedback({
        user: { id: ADA.id },
        appId: agents.shared,
        conversationId: 'c1',
        messageId,
        rating,
        agentId: agents.shared
      });
    }
    const { signals } = await activity();
    assert.deepEqual(signals, {
      rejectedApprovals: 1,
      stoppedRuns: 1,
      badRatings: 1,
      ratings: 2,
      averageRating: 3
    });
  });
});

describe('without data', () => {
  it('has zeros, and says when nothing is recorded', async () => {
    const empty = await activity();
    assert.equal(empty.runs.total, 0);
    assert.equal(empty.tracking, true);
    assert.deepEqual([empty.agents, empty.models, empty.causes], [[], [], []]);
    platform.features.usageTracking = false;
    await run(agents.shared);
    assert.deepEqual(await records(), []);
    assert.equal((await activity()).tracking, false);
  });

  it('tokens of days before runs were counted do not raise the tokens per run', async () => {
    await call(agents.shared, 400);
    assert.equal((await activity({ agentId: agents.shared })).agents[0].tokensPerRun, null);
  });

  it('an agent that becomes private is not named from the cache', async () => {
    await call(agents.shared, 400);
    assert.equal((await activity()).agents[0].agent.name, 'Weekly report');
    await getAgentRepository().setShares(agents.shared, [], { actor: ADA });
    assert.equal((await agentActivity(RANGE)).agents[0].agent.kind, 'private');
  });
});
