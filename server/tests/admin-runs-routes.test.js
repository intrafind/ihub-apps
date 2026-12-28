// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Runs API (#3782, `server/routes/admin/runs.js`) over the real job
 * store, admission records, access check and audit log.
 *
 * Covered: the list (every job with state, process, attempts, principal and
 * model, metadata only; the filters; the cursor, also when a run is removed
 * or added while paging; 400 for a bad filter; the
 * pause in the response), the audited stop (a queued run ends as cancelled, a
 * running one stops, the runs it started are stopped with it, 404 for an
 * unknown run, 409 for one that ended, also a chat run whose job ended without
 * a record (nothing on its chat is aborted) and a workflow or agent run whose
 * execution ended; a chat run that still runs under a job that ended paused is
 * stopped; every call in the audit log), pause and
 * resume (stored, audited, 400 for a bad drain time), and that
 * `GET /api/runs` is no longer served. The sub-agents of a run (#4663): what a
 * row says of them and never their task, the filter, and the admin's stop of
 * one that works in the background (stopped, audited, 403 to a non-admin).
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startRunAccessHarness, USERS } from './helpers/runAccessHarness.js';
import { byCodeUnit } from './golden/byCodeUnit.js';

const KEY = '78'.repeat(32);
const WORKER = 'bootadm:0:6101';

let h;
let executor;
let documents;
let platform;
let hosts;
let jobsModule;
let pauseModule;

const users = {
  alice: { id: 'alice', active: true, internalGroups: ['users'] },
  bob: { id: 'bob', active: true, internalGroups: ['users'] }
};
const lookupUser = userId =>
  Object.hasOwn(users, userId) ? { found: true, record: users[userId] } : { found: false };

/** A host that holds a run open until the test ends it, and records ends. */
function probe() {
  const gates = new Map();
  const ended = [];
  const host = {
    async execute({ head, signal }) {
      const gate = gates.get(head.runId);
      if (!gate) return { state: 'done', code: 'DONE' };
      return new Promise(resolve => {
        gate.release = resolve;
        gate.started();
        signal.addEventListener('abort', () => resolve({ state: 'cancelled', code: 'CANCELLED' }));
      });
    },
    async onEnded(head, end) {
      ended.push([head.runId, end.state, end.code]);
    }
  };
  const hold = runId => {
    const gate = {};
    gate.startedP = new Promise(resolve => (gate.started = resolve));
    gates.set(runId, gate);
    return {
      started: gate.startedP,
      release: () => gate.release?.({ state: 'done', code: 'DONE' })
    };
  };
  return { host, hold, ended };
}

before(async () => {
  h = await startRunAccessHarness();
  // A claim resolves the run's principal with the groups' permissions.
  const { default: configCache } = await import('../configCache.js');
  configCache.setCacheEntry('config/groups.json', {
    groups: {
      users: { id: 'users', permissions: { apps: ['*'], models: ['*'], prompts: [] } },
      admins: {
        id: 'admins',
        inherits: ['users'],
        permissions: { apps: ['*'], models: ['*'], prompts: [], adminAccess: true }
      }
    }
  });
  const { getStorage } = await import('../storage/bootstrap.js');
  documents = getStorage().documents;
  jobsModule = {
    ...(await import('../services/run/jobs/RunExecutor.js')),
    ...(await import('../services/run/jobs/JobStore.js')),
    ...(await import('../services/run/jobs/jobSeal.js')),
    ...(await import('../services/run/jobs/admission.js'))
  };
  pauseModule = await import('../services/run/unattendedPause.js');
});

after(async () => {
  await executor?.shutdown({ graceMs: 50 });
  jobsModule?.setRunExecutorForTests(null);
  await h.stop();
});

beforeEach(async () => {
  await executor?.shutdown({ graceMs: 50 });
  for (const namespace of ['run-admission', 'run-pools', 'run-jobs', 'run-claims']) {
    const page = await documents.list(namespace, { limit: 1000 });
    for (const item of page.items) await documents.delete(namespace, item.key);
  }
  platform = { runs: { unattended: { maxConcurrent: 1, maxConcurrentPerUser: 1 } } };
  hosts = probe();
  const { RunExecutor, JobStore, createJobSeal, setRunExecutorForTests } = jobsModule;
  executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      onIntegrity: () => {}
    }),
    recipeFor: () => hosts.host,
    workerId: WORKER,
    platform: () => platform,
    claimOptions: { lookupUser, documents },
    groundOf: async () => null,
    bus: { publish: () => true, subscribe: () => () => {}, request: async () => null }
  });
  setRunExecutorForTests(executor);
});

let sequence = 0;
function specOf({
  principal = 'alice',
  kind = 'scheduled',
  origin = 'schedule',
  parentRunId
} = {}) {
  sequence += 1;
  return {
    runId: `adm${sequence}-${Date.now().toString(36)}`,
    kind,
    origin,
    resumable: false,
    recipe: { source: 'probe', taskId: `task-${sequence}`, modelId: 'gpt-test' },
    principalRef: {
      type: 'user',
      id: principal,
      authMode: 'local',
      groups: ['users'],
      capturedAt: new Date().toISOString()
    },
    ownerId: principal,
    model: 'gpt-test',
    ...(parentRunId ? { parentRunId } : {})
  };
}

const admin = { user: USERS.admin };

/** The audit entries about the pause. */
async function pauseAuditEntries() {
  const { flushAuditLog } = await import('../services/AuditLogService.js');
  await flushAuditLog();
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = path.join(process.env.CONTENTS_DIR, 'data', 'audit-log');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(name => name.endsWith('.jsonl'))
    .flatMap(name => fs.readFileSync(path.join(dir, name), 'utf8').split('\n'))
    .filter(line => line.trim())
    .map(line => JSON.parse(line))
    .filter(entry => entry.resource === 'runs' && entry.resourceId === 'unattended');
}

/** A running run of alice and a queued one behind it (one slot). */
async function runningAndQueued() {
  const running = specOf();
  const gate = hosts.hold(running.runId);
  await executor.submit(running);
  await gate.started;
  // Behind it in the queue (one slot). Not poked: `idle()` would wait for the held run.
  const queued = specOf();
  await executor.submit(queued, { poke: false });
  return { running, queued, gate };
}

/** The keys a row may have: metadata, never content. */
const ROW_KEYS = [
  'actsAs',
  'agentId',
  'agentKind',
  'agentName',
  'appId',
  'attempts',
  'cancelRequested',
  'chatId',
  'claimAgeSeconds',
  'claimedAt',
  'createdAt',
  'endReason',
  'kind',
  'lastActivityAt',
  'model',
  'needsAttention',
  'origin',
  'parentRunId',
  'pool',
  'principal',
  'reservedUntil',
  'runId',
  'stalled',
  'state',
  'subAgentCount',
  'subAgents',
  'taskId',
  'worker'
];

describe('GET /api/admin/runs', () => {
  it('lists every job with state, process, attempts, principal and model, and nothing else', async () => {
    const { running, queued, gate } = await runningAndQueued();
    const res = await h.send('get', '/api/admin/runs', admin);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(Object.keys(res.body).sort(byCodeUnit), [
      'items',
      'nextCursor',
      'unattendedPause'
    ]);
    assert.equal(res.body.nextCursor, null);
    assert.equal(res.body.unattendedPause.paused, false);
    const byId = new Map(res.body.items.map(item => [item.runId, item]));
    assert.equal(byId.size, 2);
    for (const item of res.body.items) {
      assert.deepEqual(Object.keys(item).sort(byCodeUnit), ROW_KEYS, 'metadata only');
    }
    const row = byId.get(running.runId);
    assert.equal(row.state, 'running');
    assert.equal(row.worker, WORKER);
    assert.equal(row.attempts, 1);
    assert.deepEqual(row.principal, { type: 'user', id: 'alice' });
    assert.equal(row.model, 'gpt-test');
    assert.equal(row.kind, 'scheduled');
    assert.equal(row.pool, 'unattended');
    assert.equal(row.taskId, running.recipe.taskId);
    assert.equal(typeof row.claimedAt, 'string');
    assert.ok(row.claimAgeSeconds >= 0);
    assert.equal(typeof row.reservedUntil, 'string', 'a running run is reserved for its process');
    assert.equal(typeof row.lastActivityAt, 'string');
    const waiting = byId.get(queued.runId);
    assert.equal(waiting.state, 'queued');
    assert.equal(waiting.worker, null);
    assert.equal(waiting.attempts, 0);
    assert.equal(waiting.reservedUntil, null);
    assert.equal(waiting.model, 'gpt-test');
    gate.release();
  });

  it('filters by kind, user, state, needsAttention and creation time', async () => {
    const { running, queued, gate } = await runningAndQueued();
    const bobs = specOf({ principal: 'bob', kind: 'other' });
    await executor.submit(bobs, { poke: false });
    const ids = async query =>
      (await h.send('get', `/api/admin/runs?${query}`, admin)).body.items
        .map(item => item.runId)
        .sort(byCodeUnit);
    assert.deepEqual(await ids('user=bob'), [bobs.runId]);
    assert.deepEqual(await ids('kind=scheduled'), [running.runId, queued.runId].sort(byCodeUnit));
    assert.deepEqual(await ids('state=running'), [running.runId]);
    assert.deepEqual(await ids('state=queued&user=alice'), [queued.runId]);
    assert.deepEqual(await ids('needsAttention=true'), []);
    assert.equal((await ids('needsAttention=false')).length, 3);
    assert.deepEqual(await ids('from=2999-01-01'), []);
    assert.deepEqual(await ids('to=2000-01-01'), []);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await ids(`from=${today}&to=${today}`)).length, 3, 'a day as `to` includes it');
    gate.release();
  });

  it('pages with an opaque cursor and refuses a bad one', async () => {
    const { gate } = await runningAndQueued();
    await executor.submit(specOf({ principal: 'bob' }), { poke: false });
    const seen = [];
    let cursor = null;
    do {
      const res = await h.send(
        'get',
        `/api/admin/runs?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        admin
      );
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(res.body.items.length <= 1);
      seen.push(...res.body.items.map(item => item.runId));
      cursor = res.body.nextCursor;
    } while (cursor);
    assert.equal(new Set(seen).size, 3, 'every run once');
    const bad = await h.send('get', '/api/admin/runs?cursor=not-a-cursor', admin);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'INVALID_CURSOR');
    gate.release();
  });

  /** One page of the list with `limit=1`. */
  const pageOf = async cursor => {
    const res = await h.send(
      'get',
      `/api/admin/runs?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      admin
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };

  it('goes on after the run a page ended at when a run before it is removed', async () => {
    const specs = [specOf(), specOf(), specOf()];
    for (const spec of specs) await executor.submit(spec, { poke: false });
    const ids = specs.map(spec => spec.runId).sort(byCodeUnit);
    const first = await pageOf(null);
    assert.deepEqual(
      first.items.map(item => item.runId),
      [ids[0]]
    );
    // Removed between the two requests (retention, a deleted user).
    await executor.store.delete(ids[0]);
    const second = await pageOf(first.nextCursor);
    assert.deepEqual(
      second.items.map(item => item.runId),
      [ids[1]],
      'the next run, not the one after it'
    );
  });

  it('does not list a run twice when a run is added before the one a page ended at', async () => {
    const specs = [specOf(), specOf()];
    for (const spec of specs) await executor.submit(spec, { poke: false });
    const ids = specs.map(spec => spec.runId).sort(byCodeUnit);
    const first = await pageOf(null);
    assert.deepEqual(
      first.items.map(item => item.runId),
      [ids[0]]
    );
    // Its id sorts just before the run the first page returned.
    const earlier = { ...specOf(), runId: ids[0].slice(0, -1) };
    assert.ok(earlier.runId < ids[0]);
    await executor.submit(earlier, { poke: false });
    const seen = [ids[0]];
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await pageOf(cursor);
      seen.push(...page.items.map(item => item.runId));
      cursor = page.nextCursor;
    }
    assert.deepEqual(seen, ids, 'every run once, in the order of their ids');
  });

  it('answers 400 for a filter it does not know the value of', async () => {
    for (const query of [
      'state=sleeping',
      'needsAttention=yes',
      'from=yesterday',
      'user=a%20b',
      'kind=%01',
      'agentId=chat'
    ]) {
      const res = await h.send('get', `/api/admin/runs?${query}`, admin);
      assert.equal(res.status, 400, `${query}: ${JSON.stringify(res.body)}`);
      assert.match(res.headers['content-type'], /^application\/problem\+json/);
    }
  });

  it('is for admins only', async () => {
    for (const caller of [{ user: USERS.owner }, {}]) {
      const res = await h.send('get', '/api/admin/runs', caller);
      assert.equal(res.status, 403);
    }
  });
});

describe('GET /api/admin/runs: the agent of a run (#4582)', () => {
  let agents;
  let recipes;
  let eventSpec;
  let runLog;

  before(async () => {
    agents = (await import('../services/agents/AgentRepository.js')).getAgentRepository();
    recipes = await import('../services/run/jobs/recipes.js');
    ({ eventTurnJobSpec: eventSpec } = await import('../services/run/events/eventWakeSource.js'));
    ({ default: runLog } = await import('../services/loop/RunLog.js'));
  });

  const makeAgent = (name, extra = {}) =>
    agents.create({
      owner: { id: 'alice', name: 'Alice' },
      content: { name, goal: 'secret goal', instructions: 'secret instructions' },
      ...extra
    });
  const list = async query => {
    const res = await h.send('get', `/api/admin/runs?${query}`, admin);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.items;
  };
  const scheduled = async (agent, trigger, runActsAs = undefined) => {
    const { scheduledActsAs } = await import('../services/agents/runAgent.js');
    sequence += 1;
    const run = { id: `r${sequence}`, trigger, agentId: agent.id };
    return recipes.scheduledRunSpec(
      { id: `st-${sequence}`, ownerId: 'alice', owner: { userId: 'alice', groups: ['users'] } },
      run,
      { actsAs: runActsAs === undefined ? await scheduledActsAs(run) : runActsAs }
    );
  };
  const woken = (agent, kind, origin) =>
    eventSpec(
      {
        id: `evt-${(sequence += 1)}`,
        ownerId: 'alice',
        createdAt: new Date().toISOString(),
        payload: { owner: { id: 'alice', groups: ['users'] } }
      },
      { id: `chat-${sequence}`, appId: agent.id },
      `wake${sequence}-${Date.now().toString(36)}`,
      { kind, origin }
    );

  it('finds every kind of run of one agent, and no other run', async () => {
    const agent = await makeAgent('Contract watch');
    const other = await makeAgent('Other agent');
    const chat = specOf({ kind: 'chat', origin: 'person' });
    chat.recipe = { source: 'probe', appId: agent.id, chatId: 'chat-1' };
    const specs = [
      { ...chat, agentId: agent.id },
      await scheduled(agent, 'schedule'),
      await scheduled(agent, 'webhook'),
      woken(agent, 'followup', 'followup'),
      woken(agent, 'chat', 'followup')
    ];
    for (const spec of [...specs, await scheduled(other, 'schedule'), specOf()]) {
      await executor.submit(spec, { poke: false });
    }
    // A sub-agent has no job: it belongs to the agent of the run that started it.
    const parentRunId = `parent${sequence}-${Date.now().toString(36)}`;
    const childRunId = `child${sequence}-${Date.now().toString(36)}`;
    const user = { id: 'alice' };
    await runLog.startRun({ runId: parentRunId, kind: 'chat', user, refs: { appId: agent.id } });
    await runLog.startRun({
      runId: childRunId,
      kind: 'subagent',
      user,
      parentRunId,
      refs: { chatId: 'chat-1', appId: 'chat' }
    });
    await runLog.flush();

    const rows = await list(`agentId=${agent.id}`);
    assert.deepEqual(
      rows.map(row => row.runId).sort(byCodeUnit),
      [...specs.map(spec => spec.runId), childRunId].sort(byCodeUnit)
    );
    for (const row of rows) {
      assert.deepEqual(
        [row.agentId, row.agentName, row.agentKind, row.actsAs],
        [agent.id, 'Contract watch', 'private', null]
      );
    }
    assert.equal(rows.find(row => row.runId === childRunId).kind, 'subagent');
    assert.doesNotMatch(JSON.stringify(rows), /secret/, 'never what the agent is told');

    const all = await list('limit=200');
    assert.equal(
      all.some(row => row.runId === childRunId),
      false,
      'sub-agents are listed only when asked for'
    );
    assert.equal(all.filter(row => row.agentId === null).length, 1);
    assert.ok((await list('kind=subagent')).some(row => row.runId === childRunId));
  });

  it('stops every run of one agent when it is paused with its runs, and no other run', async () => {
    const { stopRunsOfAgent } = await import('../routes/admin/runs.js');
    const agent = await makeAgent('Contract watch');
    const other = await makeAgent('Other agent');
    const own = [await scheduled(agent, 'schedule'), await scheduled(agent, 'schedule')];
    const child = { ...specOf({ parentRunId: own[0].runId }), agentId: agent.id };
    const foreign = await scheduled(other, 'schedule');
    for (const spec of [...own, child, foreign]) await executor.submit(spec, { poke: false });

    const result = await stopRunsOfAgent({ user: admin, headers: {} }, agent.id, { via: 'test' });
    assert.deepEqual(result, { stopped: 2, failed: 0 }, 'a run takes the runs it started with it');
    for (const spec of [...own, child]) {
      assert.equal((await executor.store.read(spec.runId)).state, 'cancelled');
    }
    assert.equal((await executor.store.read(foreign.runId)).state, 'queued');
    assert.equal((await h.auditEntriesFor(own[1].runId)).length, 1);
  });

  it('says whether the agent is provided or shared, and keeps the run of a deleted one', async () => {
    const provided = await makeAgent('For everyone', {
      owner: { id: '__provided__', name: 'Provided' },
      provided: { userSettableFields: [] }
    });
    const shared = await makeAgent('For the team');
    await agents.setShares(shared.id, [{ type: 'user', id: 'bob', name: 'Bob' }], {
      actor: { id: 'alice' }
    });
    const gone = await makeAgent('Gone soon');
    for (const agent of [provided, shared, gone]) {
      await executor.submit(await scheduled(agent, 'schedule'), { poke: false });
    }
    await agents.delete(gone.id);
    const byAgent = new Map((await list('limit=200')).map(row => [row.agentId, row]));
    assert.equal(byAgent.get(provided.id).agentKind, 'provided');
    assert.equal(byAgent.get(shared.id).agentKind, 'shared');
    assert.equal(byAgent.get(gone.id).agentKind, 'deleted');
    assert.equal(byAgent.get(gone.id).agentName, null);
  });

  it('marks a scheduled run of an agent with its own identity', async () => {
    const agent = await makeAgent('Market report', {
      owner: { id: '__provided__', name: 'Provided' },
      provided: { userSettableFields: [] }
    });
    await agents.setIdentity(
      agent.id,
      { identity: { mode: 'own', groups: ['users'] } },
      { actor: { id: 'admin' } }
    );
    await executor.submit(await scheduled(agent, 'schedule'), { poke: false });
    const [row] = await list(`agentId=${agent.id}`);
    assert.equal(row.actsAs, 'agent');
    assert.deepEqual(row.principal, { type: 'user', id: 'alice' }, 'who set the task up');
  });
});

describe('the sub-agents of a run (#4663)', () => {
  let runLog;
  let chats;
  let background;

  before(async () => {
    ({ default: runLog } = await import('../services/loop/RunLog.js'));
    chats = (await import('../services/chat/ChatRepository.js')).getChatRepository();
    background = await import('../services/delegation/background.js');
  });
  beforeEach(() => background._resetBackground());

  const list = async query => {
    const res = await h.send('get', `/api/admin/runs?${query}`, admin);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.items;
  };

  /** A run of alice with one sub-agent whose chat records where it stands. */
  async function parentWithSubAgent(delegate = {}) {
    const parent = specOf({ kind: 'scheduled' });
    await executor.submit(parent, { poke: false });
    sequence += 1;
    const parentChatId = `chat-${'0'.repeat(8)}-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
    const childChatId = `sub-${String(sequence).padStart(32, '0')}`;
    const childRunId = `child${sequence}-${Date.now().toString(36)}`;
    const user = { id: 'alice' };
    await runLog.startRun({
      runId: childRunId,
      kind: 'subagent',
      user,
      parentRunId: parent.runId,
      refs: { chatId: childChatId, appId: 'chat' }
    });
    await runLog.flush();
    const parentChat = await chats.ensureChat({
      chatId: parentChatId,
      ownerId: 'alice',
      appId: 'chat',
      title: 'secret parent title'
    });
    assert.ok(parentChat, 'the parent chat is stored');
    const hidden = await chats.ensureDelegateChat({
      parentChatId,
      chatId: childChatId,
      ownerId: 'alice',
      appId: 'chat',
      title: 'secret task of the sub-agent',
      origin: { kind: 'sub-agent' }
    });
    assert.ok(hidden, 'the chat of the sub-agent is stored');
    await chats.appendMessage(childChatId, { role: 'user', content: 'secret task text' });
    await chats.recordDelegate(childChatId, {
      runId: childRunId,
      parentRunId: parent.runId,
      startedAt: '2026-12-28T10:00:00.000Z',
      ...delegate
    });
    return { parent, parentChatId, childRunId };
  }

  it('lists the sub-agents of a run with state, times, reason and tokens, never the task', async () => {
    const { parent, childRunId } = await parentWithSubAgent({
      state: 'time',
      reason: 'time',
      endedAt: '2026-12-28T10:05:00.000Z',
      reportId: 'art-secret',
      reportName: 'secret report name'
    });
    await runLog.endRun(childRunId, {
      status: 'completed',
      finishReason: 'stop',
      usage: { promptTokens: 1200, completionTokens: 300 }
    });
    await runLog.flush();
    const plain = specOf();
    await executor.submit(plain, { poke: false });

    const rows = await list('limit=200');
    const row = rows.find(item => item.runId === parent.runId);
    assert.equal(row.subAgentCount, 1);
    assert.deepEqual(row.subAgents, [
      {
        runId: childRunId,
        state: 'time',
        reason: 'time',
        startedAt: '2026-12-28T10:00:00.000Z',
        endedAt: '2026-12-28T10:05:00.000Z',
        tokens: 1500,
        background: false,
        actions: []
      }
    ]);
    const other = rows.find(item => item.runId === plain.runId);
    assert.deepEqual([other.subAgents, other.subAgentCount], [[], 0]);
    assert.doesNotMatch(JSON.stringify(rows), /secret/, 'never the task, the title or the report');

    const own = (await list('kind=subagent')).find(item => item.runId === childRunId);
    assert.equal(own.subAgent.state, 'time');
    assert.equal(own.subAgent.tokens, 1500);
    assert.equal(own.parentRunId, parent.runId);
  });

  it('keeps only the runs that started a sub-agent with withSubAgents=true', async () => {
    const { parent } = await parentWithSubAgent({ state: 'completed' });
    await executor.submit(specOf(), { poke: false });
    assert.deepEqual(
      (await list('withSubAgents=true')).map(item => item.runId),
      [parent.runId]
    );
    const bad = await h.send('get', '/api/admin/runs?withSubAgents=perhaps', admin);
    assert.equal(bad.status, 400);
  });

  it('stops a sub-agent that works in the background for an admin, and writes the audit entry', async () => {
    const { parent, parentChatId, childRunId } = await parentWithSubAgent({
      state: 'running',
      background: true
    });
    const controller = new AbortController();
    background.registerBackground(childRunId, {
      controller,
      chatId: parentChatId,
      ownerId: 'alice',
      parentRunId: parent.runId,
      title: 'secret task of the sub-agent',
      startedAt: '2026-12-28T10:00:00.000Z'
    });

    const [listed] = (await list('withSubAgents=true'))[0].subAgents;
    assert.deepEqual(
      [listed.state, listed.background, listed.actions],
      ['running', true, ['cancel']]
    );

    for (const caller of [{ user: USERS.owner }, { user: USERS.otherUser }, {}]) {
      const refused = await h.send('post', `/api/admin/runs/${childRunId}/_cancel`, caller);
      assert.equal(refused.status, 403);
    }
    assert.equal(controller.signal.aborted, false, 'nobody but an admin stops it');
    assert.deepEqual(await h.auditEntriesFor(childRunId), []);

    const res = await h.send('post', `/api/admin/runs/${childRunId}/_cancel`, admin);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.effect, 'sub_agent_stopped');
    assert.equal(controller.signal.aborted, true);
    assert.equal(controller.signal.reason.code, background.BACKGROUND_STOP_CODES.ADMIN);

    const entries = await h.auditEntriesFor(childRunId);
    assert.equal(entries.length, 1, JSON.stringify(entries));
    assert.equal(entries[0].actor.id, USERS.admin.id);
    assert.equal(entries[0].summary, 'Admin stopped a run');
    assert.equal(entries[0].result, 'success');
    assert.equal(entries[0].details.runKind, 'subagent');
    assert.equal(entries[0].details.principalId, 'alice', 'whose sub-agent it was');
    assert.doesNotMatch(JSON.stringify(entries), /secret/);
  });

  it('answers 409 for a sub-agent the answer waits for, and audits the attempt', async () => {
    const { childRunId } = await parentWithSubAgent({ state: 'running' });
    const res = await h.send('post', `/api/admin/runs/${childRunId}/_cancel`, admin);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'RUN_NOT_ACTIVE');
    const entries = await h.auditEntriesFor(childRunId);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].result, 'failure');
  });
});

describe('GET /api/runs', () => {
  it('is no longer the admin list: an admin gets their own runs only (Activity, #3782)', async () => {
    const { running, gate } = await runningAndQueued();
    try {
      // The admin list holds alice's run; the caller's own list of the admin does not.
      const listed = await h.send('get', '/api/admin/runs', admin);
      assert.ok(listed.body.items.some(row => row.runId === running.runId));
      const res = await h.send('get', '/api/runs', admin);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual(res.body.items, []);
      assert.equal('persisted' in res.body, false);
    } finally {
      gate.release();
    }
  });
});

describe('POST /api/admin/runs/{runId}/_cancel', () => {
  it('ends a queued run as cancelled, tells its host, and writes the audit entry', async () => {
    const { queued, gate } = await runningAndQueued();
    const res = await h.send('post', `/api/admin/runs/${queued.runId}/_cancel`, admin);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body, {
      runId: queued.runId,
      effect: null,
      jobState: 'cancelled',
      children: []
    });
    assert.equal((await executor.store.read(queued.runId)).state, 'cancelled');
    assert.deepEqual(hosts.ended, [[queued.runId, 'cancelled', 'CANCELLED']]);
    const entries = await h.auditEntriesFor(queued.runId);
    assert.equal(entries.length, 1, JSON.stringify(entries));
    assert.equal(entries[0].actor.id, USERS.admin.id);
    assert.equal(entries[0].result, 'success');
    assert.equal(entries[0].summary, 'Admin stopped a run');
    assert.equal(entries[0].details.principalId, 'alice', 'whom the run runs as');
    assert.equal(entries[0].details.jobState, 'cancelled');
    assert.equal(entries[0].details.runKind, 'scheduled');
    gate.release();
  });

  it('stops a running run and the runs it started', async () => {
    platform.runs.unattended = { maxConcurrent: 1, maxConcurrentPerUser: 1 };
    const parent = specOf();
    const gate = hosts.hold(parent.runId);
    await executor.submit(parent);
    await gate.started;
    const child = specOf({ parentRunId: parent.runId });
    await executor.submit(child, { poke: false });
    const grandchild = specOf({ parentRunId: child.runId });
    await executor.submit(grandchild, { poke: false });

    const res = await h.send('post', `/api/admin/runs/${parent.runId}/_cancel`, admin);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.jobState, 'running', 'its process stops it at its next step');
    assert.deepEqual(
      res.body.children.map(item => [item.runId, item.jobState]).sort(byCodeUnit),
      [
        [child.runId, 'cancelled'],
        [grandchild.runId, 'cancelled']
      ].sort(byCodeUnit)
    );
    await executor.idle();
    assert.equal((await executor.store.read(parent.runId)).state, 'cancelled');
    assert.equal((await executor.store.read(child.runId)).state, 'cancelled');
    assert.equal((await executor.store.read(grandchild.runId)).state, 'cancelled');
    const [entry] = await h.auditEntriesFor(parent.runId);
    assert.deepEqual(
      entry.details.children.sort(byCodeUnit),
      [child.runId, grandchild.runId].sort(byCodeUnit)
    );
  });

  it('answers 409 for a run that ended, and audits the attempt', async () => {
    const done = specOf();
    await executor.submit(done);
    await executor.idle();
    assert.equal((await executor.store.read(done.runId)).state, 'done');
    const res = await h.send('post', `/api/admin/runs/${done.runId}/_cancel`, admin);
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.code, 'RUN_NOT_ACTIVE');
    const [entry] = await h.auditEntriesFor(done.runId);
    assert.equal(entry.result, 'failure');
    assert.equal(entry.details.stoppedSomething, false);
  });

  it('answers 409 for a chat run whose job ended without a record, and aborts nothing on its chat', async () => {
    // A chat answer that ended before it ran (refused, or stopped while
    // queued) keeps no record of its run: only the job is left. A stop of it
    // must not reach the chat, where a newer turn may be producing.
    const spec = specOf({ kind: 'chat', origin: 'person' });
    const chatId = `chat-${spec.runId}`;
    spec.recipe = { ...spec.recipe, chatId };
    spec.chatId = chatId;
    await executor.submit(spec);
    await executor.idle();
    const ended = (await executor.store.read(spec.runId)).state;
    assert.ok(['done', 'failed'].includes(ended), ended);
    const { activeRequests } = await import('../sse.js');
    const newerTurn = new AbortController();
    activeRequests.set(chatId, newerTurn);
    try {
      const res = await h.send('post', `/api/admin/runs/${spec.runId}/_cancel`, admin);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.equal(res.body.code, 'RUN_NOT_ACTIVE');
      assert.equal(newerTurn.signal.aborted, false, 'the chat request is not aborted');
      assert.equal(activeRequests.get(chatId), newerTurn);
      const [entry] = await h.auditEntriesFor(spec.runId);
      assert.equal(entry.result, 'failure');
      assert.equal(entry.details.effect ?? null, null);
      assert.equal(entry.details.stoppedSomething, false);
    } finally {
      activeRequests.delete(chatId);
    }
  });

  it('stops a chat run that still runs under a job that ended paused, and answers 200', async () => {
    // A stored turn that paused for an approval settles its job (`done`,
    // `PAUSED`); the answer then runs in memory under the same run id, with
    // its record open and its run bound to the chat's stream.
    const { runId, chatId } = await h.seedUserRun(USERS.owner);
    const spec = { ...specOf({ kind: 'chat', origin: 'person' }), runId, chatId };
    spec.recipe = { ...spec.recipe, chatId };
    const execute = hosts.host.execute;
    hosts.host.execute = async () => ({ state: 'done', code: 'PAUSED' });
    try {
      await executor.submit(spec);
      await executor.idle();
    } finally {
      hosts.host.execute = execute;
    }
    assert.equal((await executor.store.read(runId)).state, 'done');
    const { activeRequests } = await import('../sse.js');
    const { bindStreamRun, unbindStreamRun } = await import('../services/loop/RunStream.js');
    const answer = new AbortController();
    activeRequests.set(chatId, answer);
    bindStreamRun(chatId, runId, null);
    try {
      const res = await h.send('post', `/api/admin/runs/${runId}/_cancel`, admin);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.effect, 'chat_aborted');
      assert.equal(res.body.jobState, 'done');
      assert.equal(answer.signal.aborted, true, 'the running answer is aborted');
      const [entry] = await h.auditEntriesFor(runId);
      assert.equal(entry.result, 'success');
      assert.equal(entry.details.effect, 'chat_aborted');
    } finally {
      activeRequests.delete(chatId);
      unbindStreamRun(chatId, runId);
    }
  });

  it('answers 409 for a workflow or agent run whose execution ended, and leaves it as it is', async () => {
    const { getWorkflowEngineV2 } = await import('../services/workflow/v2/engine.js');
    const engine = getWorkflowEngineV2();
    const statuses = new Map();
    const cancelled = [];
    engine.getState = async id =>
      statuses.has(id) ? { executionId: id, status: statuses.get(id) } : null;
    engine.cancelAnywhere = async id => {
      cancelled.push(id);
      return { executionId: id, status: 'cancelled' };
    };
    try {
      for (const status of ['completed', 'cancelled', 'failed']) {
        const spec = specOf({ kind: 'agent', origin: 'person' });
        await executor.submit(spec);
        await executor.idle();
        statuses.set(spec.runId, status);
        const res = await h.send('post', `/api/admin/runs/${spec.runId}/_cancel`, admin);
        assert.equal(res.status, 409, `${status}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'RUN_NOT_ACTIVE');
        const [entry] = await h.auditEntriesFor(spec.runId);
        assert.equal(entry.summary, 'Admin sent a stop to a run; nothing was running');
        assert.equal(entry.result, 'failure');
      }
      assert.deepEqual(
        cancelled,
        [],
        'an ended execution is not cancelled (a failed one stays failed)'
      );

      // One that still runs is cancelled.
      const live = specOf({ kind: 'agent', origin: 'person' });
      await executor.submit(live);
      await executor.idle();
      statuses.set(live.runId, 'running');
      const res = await h.send('post', `/api/admin/runs/${live.runId}/_cancel`, admin);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.effect, 'execution_cancelled');
      assert.deepEqual(cancelled, [live.runId]);
    } finally {
      delete engine.getState;
      delete engine.cancelAnywhere;
    }
  });

  it('answers 404 for a run nobody recorded, and 403 to anybody but an admin', async () => {
    const unknown = await h.send('post', '/api/admin/runs/run-unknown-0001/_cancel', admin);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'NOT_FOUND');
    const { queued, gate } = await runningAndQueued();
    for (const caller of [{ user: USERS.owner }, { user: USERS.otherUser }, {}]) {
      const res = await h.send('post', `/api/admin/runs/${queued.runId}/_cancel`, caller);
      assert.equal(res.status, 403);
    }
    assert.equal((await executor.store.read(queued.runId)).state, 'queued', 'nothing stopped');
    assert.deepEqual(await h.auditEntriesFor(queued.runId), []);
    gate.release();
  });
});

describe('POST /api/admin/runs/_pause-unattended and _resume', () => {
  it('stores the pause, shows it in the list, writes both to the audit log', async () => {
    const before = (await pauseAuditEntries()).length;
    const paused = await h.send('post', '/api/admin/runs/_pause-unattended', admin, {
      drainMinutes: 5
    });
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    assert.equal(paused.body.paused, true);
    assert.equal(paused.body.drainMinutes, 5);
    assert.equal(paused.body.draining, true);
    const list = await h.send('get', '/api/admin/runs', admin);
    assert.equal(list.body.unattendedPause.paused, true);

    // While paused a scheduled run waits.
    const held = specOf();
    await executor.submit(held);
    await executor.idle();
    assert.equal((await executor.store.read(held.runId)).state, 'queued');

    const resumed = await h.send('post', '/api/admin/runs/_resume', admin);
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.paused, false);
    assert.equal((await pauseModule.readUnattendedPause()).paused, false);
    await executor.sweep();
    await executor.idle();
    assert.equal((await executor.store.read(held.runId)).state, 'done');

    const entries = (await pauseAuditEntries()).slice(before);
    assert.deepEqual(
      entries.map(entry => [entry.summary, entry.actor.id]),
      [
        ['Admin paused unattended runs', USERS.admin.id],
        ['Admin resumed unattended runs', USERS.admin.id]
      ]
    );
    assert.equal(entries[0].details.drainMinutes, 5);
  });

  it('answers 400 for a drain time that is not a whole number of minutes up to a day', async () => {
    for (const body of [{}, { drainMinutes: -1 }, { drainMinutes: 1441 }, { drainMinutes: '5' }]) {
      const res = await h.send('post', '/api/admin/runs/_pause-unattended', admin, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.code, 'VALIDATION_FAILED');
    }
    assert.equal((await pauseModule.readUnattendedPause()).paused, false);
  });

  it('is for admins only', async () => {
    for (const [path, body] of [
      ['/api/admin/runs/_pause-unattended', { drainMinutes: 0 }],
      ['/api/admin/runs/_resume', undefined]
    ]) {
      const res = await h.send('post', path, { user: USERS.owner }, body);
      assert.equal(res.status, 403);
    }
    assert.equal((await pauseModule.readUnattendedPause()).paused, false);
  });
});
