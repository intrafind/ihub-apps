// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The change record of agents (`services/agents/agentChanges.js`): each tool
 * call of an agent's run that may have changed something leaves one entry, on
 * every path that runs one (the agent loop, a sub-agent, a workflow's Action
 * step, a run a restart cut off), with who allowed it and what came of it and
 * nothing of what was sent. It outlives the agent and forgets a deleted person.
 *
 * Run: node --test server/tests/agent-changes.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agent-changes-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { default: logger } = await import('../utils/logger.js');
const { bootstrapStorage, getStorage, readFacet, shutdownStorageBootstrap } =
  await import('../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../utils/authorization.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { getRunSummaryRepository } = await import('../services/runtime/RunSummaryRepository.js');
const { AgentLoop } = await import('../services/loop/AgentLoop.js');
const { approvalSeam } = await import('../services/loop/seams/approvalSeam.js');
const { createRunContext, childRunContext, withToolGrant } =
  await import('../services/run/RunContext.js');
const { RunService } = await import('../services/run/RunService.js');
const { toolRunner } = await import('../services/run/ToolRunner.js');
const { auditAgentToolCall, settleAgentToolCallRecords } =
  await import('../services/run/runAudit.js');
const { appendAgentChange, cleanupAgentChanges, listAgentChanges, runAgentChangesCleanup } =
  await import('../services/agents/agentChanges.js');
const { RUNTIME_NAMESPACES } = await import('../storage/namespaces.js');
const { WorkflowEngineV2 } = await import('../services/workflow/v2/engine.js');
const { deleteAgentWithData } = await import('../services/agents/agentDeletion.js');
const { USER_CLEANUP_STEPS } = await import('../services/userDeletion.js');
const { METRIC_LABEL_KEYS, initializeMetrics } = await import('../telemetry/metrics.js');
const { default: registerAgentChangeRoutes } = await import('../routes/admin/agentChanges.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { makeClient, sseResponse, captureRunLog, MODELS } =
  await import('./loop/helpers/llmFixtures.js');

const MARKER = 'change-marker-7731';
const ADA = {
  id: 'user-ada',
  name: 'Ada',
  groups: ['authenticated'],
  permissions: { models: ['*'], apps: ['*'], integrations: ['*'], tools: ['*'] }
};
const ADMIN = { id: 'user-admin', name: 'Root', groups: ['authenticated', 'admins'] };

const tool = (action, extra = {}) => ({
  id: `jira__${action}`,
  name: `jira__${action}`,
  description: action,
  _integration: { instanceId: 'jira', instanceLabel: 'Jira (EU)', action, actionTitle: action },
  sideEffect: 'write',
  parameters: { type: 'object', properties: { text: { type: 'string' } } },
  ...extra
});

const counted = [];
const logged = [];

before(async () => {
  fsSync.mkdirSync(path.join(baseDir, 'contents', 'config'), { recursive: true });
  fsSync.writeFileSync(
    path.join(baseDir, 'contents', 'config', 'users.json'),
    JSON.stringify({
      users: { [ADA.id]: { id: ADA.id, username: 'ada', name: 'Ada Lovelace', active: true } }
    })
  );
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  configCache.setCacheEntry('config/platform.json', {});
  configCache.setCacheEntry('config/features.json', { agents: true });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: { id: 'authenticated', permissions: { apps: [], agents: true } },
        admins: { id: 'admins', permissions: { adminAccess: true } }
      }
    })
  );
  const instrument = name => ({
    add: (value, labels) => counted.push({ name, value, labels }),
    record: (value, labels) => counted.push({ name, value, labels }),
    addCallback() {}
  });
  initializeMetrics({
    getMeter: () => ({
      createCounter: instrument,
      createUpDownCounter: instrument,
      createHistogram: instrument,
      createObservableGauge: instrument,
      createObservableCounter: instrument,
      createObservableUpDownCounter: instrument
    })
  });
  for (const level of ['debug', 'info', 'warn', 'error']) {
    const write = logger[level].bind(logger);
    logger[level] = (...args) => {
      logged.push(JSON.stringify(args));
      return write(...args);
    };
  }
});

after(async () => {
  await settleAgentToolCallRecords();
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  counted.length = 0;
  logged.length = 0;
});

const newAgent = () =>
  getAgentRepository().create({
    owner: ADA,
    content: { name: 'Ticket helper', goal: 'Keep tickets tidy', tools: {}, mode: 'free' }
  });

const runOf = (agent, extra = {}) =>
  withToolGrant(
    createRunContext({ principal: ADA, agentId: agent?.id ?? null, agentVersion: 3, ...extra }),
    ['any'],
    { runId: `chat-${Math.random().toString(16).slice(2)}` }
  );

const chunk = (delta, reason = null) => ({ choices: [{ index: 0, delta, finish_reason: reason }] });

/** One turn on the real loop: the model calls `def`, then answers. */
async function callTool(def, { run, seams = [], executeTool, refs = {}, signal } = {}) {
  const { runLog, baseDir: dir } = await captureRunLog();
  const script = [
    [
      chunk({
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: def.id, arguments: JSON.stringify({ text: MARKER }) }
          }
        ]
      }),
      chunk({}, 'tool_calls'),
      '[DONE]'
    ],
    [chunk({ role: 'assistant', content: 'Done.' }), chunk({}, 'stop'), '[DONE]']
  ];
  const { client } = makeClient({
    runLog,
    transport: async () => sseResponse(script.shift())
  });
  const loop = new AgentLoop({
    llmClient: client,
    runLog,
    logger: { debug() {}, info() {}, warn() {}, error() {} }
  });
  const result = await loop.run({
    model: MODELS.openai,
    runId: run.runId,
    messages: [{ role: 'user', content: 'Go' }],
    tools: [def],
    meta: { run },
    refs,
    seams,
    signal,
    executeTool: executeTool || (async () => ({ ok: true, echo: MARKER }))
  });
  await settleAgentToolCallRecords();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  return result;
}

const entriesOf = async agent => (await listAgentChanges(agent.id)).items;

describe('what is recorded', () => {
  it('says what ran where, for whom and what came of it, and nothing of what was sent', async () => {
    const agent = await newAgent();
    const run = runOf(agent, { origin: 'schedule', schedule: { taskId: 't1', runId: 'r1' } });
    await callTool(tool('add_comment'), { run });
    const [entry, ...rest] = await entriesOf(agent);
    assert.equal(rest.length, 0);
    assert.ok(Date.now() - Date.parse(entry.ts) < 60_000);
    delete entry.id;
    delete entry.ts;
    assert.deepEqual(entry, {
      agentId: agent.id,
      agentVersion: 3,
      agentName: 'Ticket helper',
      actsAs: { kind: 'person', name: 'Ada Lovelace' },
      integration: { id: 'jira', name: 'Jira (EU)' },
      tool: { id: 'jira__add_comment', name: 'add_comment' },
      sideEffect: 'write',
      allowedBy: 'not_needed',
      result: 'succeeded',
      runId: run.runId,
      parentRunId: null,
      origin: 'schedule'
    });
    // The marker was an argument and in the result.
    const dir = path.join(baseDir, 'contents', 'data', 'agent-changes', agent.id);
    const [file] = await fs.readdir(dir);
    const stored = await fs.readFile(path.join(dir, file), 'utf8');
    assert.ok(!stored.includes(MARKER));
    assert.ok(!stored.includes(ADA.id), 'the person by reference only');
    // The provider converter's own debug lines are not this feature's.
    const ours = logged.filter(line => !line.includes('"OpenAIConverter"'));
    assert.ok(!ours.join('\n').includes(MARKER));
    assert.ok(!JSON.stringify(counted).includes(MARKER));
    const metric = counted.filter(entry => entry.name === 'ihub.agent.changes');
    assert.deepEqual(
      metric.map(entry => entry.labels),
      [{ 'ihub.agent_change.outcome': 'recorded' }]
    );
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_change.outcome'));
  });

  it('leaves out a trusted read and a run of no agent, not a read a remote server claims', async () => {
    const agent = await newAgent();
    await callTool(tool('search', { sideEffect: 'read' }), { run: runOf(agent) });
    await callTool(tool('add_comment'), { run: runOf(null) });
    assert.deepEqual(await entriesOf(agent), []);
    const claimed = {
      id: 'crm__list',
      name: 'crm__list',
      _mcp: { serverId: 'crm', originalName: 'list', annotations: { readOnlyHint: true } },
      parameters: { type: 'object', properties: {} }
    };
    await callTool(claimed, { run: runOf(agent) });
    const [entry] = await entriesOf(agent);
    assert.equal(entry.sideEffect, 'unknown');
    assert.equal(entry.integration.id, 'crm');
  });

  it('names what came of a call: failed, refused, stopped while it ran', async () => {
    const agent = await newAgent();
    const run = () => runOf(agent);
    const failing = error => ({
      run: run(),
      executeTool: async () => {
        throw error;
      }
    });
    await callTool(tool('failed'), failing(new Error('no such ticket')));
    await callTool(
      tool('refused'),
      failing(Object.assign(new Error('not granted'), { name: 'ToolCallRefusedError' }))
    );
    await callTool(tool('late'), failing(Object.assign(new Error('late'), { code: 'ETIMEDOUT' })));
    const stop = new AbortController();
    await callTool(tool('stopped'), {
      run: run(),
      signal: stop.signal,
      executeTool: () => {
        stop.abort();
        return new Promise(() => {});
      }
    }).catch(() => {});
    const results = Object.fromEntries(
      (await entriesOf(agent)).map(entry => [entry.tool.name, [entry.result, entry.allowedBy]])
    );
    assert.deepEqual(results, {
      failed: ['failed', 'not_needed'],
      refused: ['refused', null],
      late: ['unknown', 'not_needed'],
      stopped: ['unknown', 'not_needed']
    });
  });

  it('names who allowed a call, and one that waits for a person', async () => {
    const agent = await newAgent();
    const asks = tool('ask', { approval: 'always', approvalSource: 'app' });
    const cases = {
      held: [asks, { raise: async () => ({ id: 'i1' }) }],
      denied: [asks, { headless: true, fallback: 'deny' }],
      approved: [asks, { isGranted: () => true }],
      without_asking: [asks, { isGranted: () => true, grantedAs: () => 'without_asking' }],
      reviewed: [asks, { raise: async () => ({ id: 'i2' }), review: async () => true }],
      rule: [
        tool('rule'),
        { resolvePolicy: () => ({ approval: 'never', rule: { decision: 'allow' } }) }
      ]
    };
    const got = {};
    for (const [name, [def, options]] of Object.entries(cases)) {
      const run = runOf(agent);
      await callTool(def, { run, seams: [approvalSeam(options)] });
      const entry = (await entriesOf(agent)).find(item => item.runId === run.runId);
      got[name] = [entry.result, entry.allowedBy];
    }
    assert.deepEqual(got, {
      held: ['held', null],
      denied: ['refused', null],
      approved: ['succeeded', 'approved'],
      without_asking: ['succeeded', 'without_asking'],
      reviewed: ['succeeded', 'without_asking'],
      rule: ['succeeded', 'rule']
    });
  });
});

describe('every path', () => {
  it('records a sub-agent’s change with the agent and the run that started it', async () => {
    const agent = await newAgent();
    const parent = runOf(agent);
    const child = withToolGrant(childRunContext(parent), ['any'], { runId: 'subagent-1' });
    await callTool(tool('add_comment'), { run: child });
    const [entry] = await entriesOf(agent);
    assert.equal(entry.agentId, agent.id);
    assert.equal(entry.runId, 'subagent-1');
    assert.equal(entry.parentRunId, parent.runId);
  });

  it('records a workflow’s steps with the agent that started it, and none for another workflow', async () => {
    const agent = await newAgent();
    for (const [runId, appId] of [
      ['wf-exec-agent', agent.id],
      ['wf-exec-app', 'some-app']
    ]) {
      await getRunSummaryRepository().put({
        runId,
        kind: 'workflow',
        status: 'running',
        ownerId: ADA.id,
        startedAt: new Date().toISOString(),
        refs: { appId }
      });
    }
    // An Agent step: a segment on the loop.
    const step = createRunContext({ principal: ADA, runId: 'wf-exec-agent' });
    await callTool(tool('by_agent_step'), {
      run: step,
      refs: { chatId: 'workflow:wf-exec-agent' }
    });
    // An Action step: no loop.
    const real = toolRunner.execute;
    toolRunner.execute = async () => ({ ok: true });
    try {
      const service = new RunService({ toolsForApp: async () => [tool('by_action_step')] });
      for (const runId of ['wf-exec-agent', 'wf-exec-app']) {
        const answer = await service.runAction(runId, {
          stepId: 's1',
          principal: ADA,
          action: 'jira:by_action_step',
          args: { text: MARKER },
          approved: true
        });
        assert.equal(answer.status, 'ok');
      }
    } finally {
      toolRunner.execute = real;
    }
    await settleAgentToolCallRecords();
    const entries = await entriesOf(agent);
    assert.deepEqual(entries.map(entry => [entry.tool.name, entry.allowedBy, entry.runId]).sort(), [
      ['by_action_step', 'approved', 'wf-exec-agent'],
      ['by_agent_step', 'not_needed', 'wf-exec-agent']
    ]);
  });

  it('names the action, the system and the person of a workflow step a restart cut off', async () => {
    const agent = await newAgent();
    const runId = 'wf-exec-cut-off';
    await getRunSummaryRepository().put({
      runId,
      kind: 'workflow',
      status: 'running',
      ownerId: ADA.id,
      startedAt: new Date().toISOString(),
      refs: { appId: agent.id }
    });
    configCache.setCacheEntry('config/integrations.json', {
      installed: [{ id: 'jira', label: { en: 'Jira (EU)' } }]
    });
    const action = (id, name) => ({ id, kind: 'action', action: name });
    const definition = {
      steps: [
        action('comment', 'jira:add_comment'),
        action('remember', 'memory.read-section'),
        { id: 'report', kind: 'agent-step', tools: ['jira'] }
      ]
    };
    const running = Object.fromEntries(
      definition.steps.map(({ id }) => [id, { status: 'running', callId: `${id}.1` }])
    );
    const state = { data: { _workflow: { startedBy: ADA.id } }, steps: running };
    // Another process than the one that started the run: it holds no principal.
    const engine = new WorkflowEngineV2({
      definitions: { get: async () => ({ definition }) },
      stepStates: {
        latest: async () => ({ epoch: 1, record: { steps: running } }),
        changeLatest: async (_id, change) => ({ steps: change(running) })
      },
      stateManager: { update: async () => {}, get: async () => state }
    });
    engine._needsAttention = async () => {};
    assert.equal(await engine._endWithUnknownSteps(runId, state), true);
    await settleAgentToolCallRecords();
    const entries = (await entriesOf(agent)).sort((a, b) => a.tool.id.localeCompare(b.tool.id));
    assert.deepEqual(
      entries.map(entry => [entry.tool, entry.integration, entry.result, entry.actsAs.name]),
      [
        [
          { id: 'jira__add_comment', name: 'add_comment' },
          { id: 'jira', name: 'Jira (EU)' },
          'unknown',
          'Ada Lovelace'
        ],
        [
          { id: 'workflow-step.agent-step', name: 'workflow-step.agent-step' },
          null,
          'unknown',
          'Ada Lovelace'
        ]
      ]
    );
  });

  it('counts an entry it could not write, and the caller goes on', async () => {
    const agent = await newAgent();
    // A file where the agent's directory would be.
    const dir = path.join(baseDir, 'contents', 'data', 'agent-changes');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, agent.id), '');
    const result = await callTool(tool('add_comment'), { run: runOf(agent) });
    assert.equal(result.status, 'completed');
    assert.ok(
      counted.some(
        entry =>
          entry.name === 'ihub.agent.changes' &&
          entry.labels['ihub.agent_change.outcome'] === 'failed'
      )
    );
    await fs.rm(path.join(dir, agent.id));
  });
});

describe('how long it stays', () => {
  const change = (agent, at, extra = {}) =>
    appendAgentChange({
      agentId: agent.id,
      agentName: 'Ticket helper',
      actsAs: 'person',
      personId: ADA.id,
      tool: { id: 't', name: 't' },
      sideEffect: 'write',
      result: 'succeeded',
      at,
      ...extra
    });

  it('stays when the agent is deleted, and the days older than the retention go', async () => {
    const agent = await newAgent();
    await change(agent, '2026-01-10T10:00:00.000Z');
    await change(agent, '2026-06-10T10:00:00.000Z');
    await deleteAgentWithData(agent, { repository: getAgentRepository() });
    assert.equal(await getAgentRepository().get(agent.id), null);
    assert.equal((await entriesOf(agent)).length, 2);

    const now = Date.parse('2026-06-30T00:00:00.000Z');
    assert.equal(await cleanupAgentChanges(0, { now }), 0, '0 keeps everything');
    assert.equal(await cleanupAgentChanges(90, { now }), 1);
    assert.deepEqual(
      (await entriesOf(agent)).map(entry => entry.ts),
      ['2026-06-10T10:00:00.000Z']
    );
    await cleanupAgentChanges(1, { now });
    assert.deepEqual(await entriesOf(agent), []);
    assert.equal(
      fsSync.existsSync(path.join(baseDir, 'contents', 'data', 'agent-changes', agent.id)),
      false
    );
  });

  it('keeps the entries of a deleted person and names them no more', async () => {
    const agent = await newAgent();
    await change(agent, '2026-06-10T10:00:00.000Z', { personId: 'user-gone' });
    assert.equal((await entriesOf(agent))[0].actsAs.name, 'user-gone');
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'agentChanges');
    assert.deepEqual(await step.run('user-gone', {}), { removed: 1 });
    const [entry] = await entriesOf(agent);
    assert.deepEqual(entry.actsAs, { kind: 'person', name: null });
  });

  it('names a person again who comes back, also where another process forgot them', async () => {
    const agent = await newAgent();
    await change(agent, '2026-06-10T10:00:00.000Z', { personId: 'user-back' });
    // Another process removes the reference this one still remembers.
    const documents = readFacet(getStorage(), 'documents');
    const namespace = RUNTIME_NAMESPACES.agentChangePeople;
    const { items } = await documents.list(namespace, { ownerId: 'user-back' });
    for (const { key } of items) await documents.delete(namespace, key);
    await change(agent, '2026-06-11T10:00:00.000Z', { personId: 'user-back' });
    assert.deepEqual(
      (await entriesOf(agent)).map(entry => entry.actsAs.name),
      ['user-back', null]
    );
  });

  it('counts what a cleanup deleted, and a cleanup that failed', async () => {
    const agent = await newAgent();
    await change(agent, '2020-01-10T10:00:00.000Z');
    const labelsOf = name => counted.filter(entry => entry.name === name).map(e => e.labels);
    await runAgentChangesCleanup();
    assert.deepEqual(labelsOf('ihub.retention.deleted'), [
      { 'ihub.retention.kind': 'agent_change', 'ihub.retention.rule': 'age' }
    ]);
    const dir = path.join(baseDir, 'contents', 'data', 'agent-changes');
    await fs.rename(dir, `${dir}-aside`);
    await fs.writeFile(dir, 'not a directory');
    try {
      await runAgentChangesCleanup();
    } finally {
      await fs.rm(dir);
      await fs.rename(`${dir}-aside`, dir);
    }
    assert.deepEqual(labelsOf('ihub.agent.changes.cleanup.duration'), [
      { 'ihub.agent_change.cleanup_outcome': 'ok' },
      { 'ihub.agent_change.cleanup_outcome': 'failed' }
    ]);
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_change.cleanup_outcome'));
  });

  it('reads past the torn line of a process that was killed', async () => {
    const agent = await newAgent();
    await change(agent, '2026-06-10T10:00:00.000Z');
    const file = path.join(baseDir, 'contents/data/agent-changes', agent.id, '2026-06-10.jsonl');
    await fs.appendFile(file, '\n{"id":"torn","ts":"2026');
    await change(agent, '2026-06-10T11:00:00.000Z');
    assert.equal((await entriesOf(agent)).length, 2);
  });
});

describe('GET /api/admin/agents/{agentId}/changes', () => {
  const routes = {};
  registerAgentChangeRoutes({
    get: (routePath, ...handlers) => {
      routes[routePath.endsWith('_export') ? 'export' : 'list'] = handlers;
    }
  });

  async function get(name, { agentId, query = {}, user = ADMIN }) {
    const req = {
      params: { agentId },
      query,
      headers: {},
      method: 'GET',
      url: '/',
      user: enhanceUserWithPermissions({ ...user, permissions: undefined }, {}, {})
    };
    const res = { statusCode: 200, body: null, headers: {} };
    res.status = code => Object.assign(res, { statusCode: code });
    res.json = res.send = body => Object.assign(res, { body });
    res.end = () => res;
    res.setHeader = (key, value) => {
      res.headers[key.toLowerCase()] = value;
      return res;
    };
    for (const handler of routes[name]) {
      let advanced = false;
      try {
        await handler(req, res, error => {
          if (error) throw error;
          advanced = true;
        });
      } catch (error) {
        errorHandler(error, req, res, () => {});
        break;
      }
      if (!advanced) break;
    }
    return res;
  }

  let agent;
  before(async () => {
    agent = await newAgent();
    for (let i = 1; i <= 5; i += 1) {
      await appendAgentChange({
        agentId: agent.id,
        agentName: i === 1 ? '=Old name' : 'Ticket helper',
        actsAs: 'person',
        personId: ADA.id,
        integration: i % 2 ? { id: 'jira', name: 'Jira' } : { id: 'crm', name: 'CRM' },
        tool: { id: 't', name: `t${i}` },
        sideEffect: 'write',
        result: i === 5 ? 'failed' : 'succeeded',
        at: `2026-06-0${i}T10:00:00.000Z`
      });
    }
  });
  const names = res => res.body.items.map(entry => entry.tool.name);

  it('pages newest first and filters by day, integration and result', async () => {
    const first = await get('list', { agentId: agent.id, query: { limit: '2' } });
    assert.deepEqual(names(first), ['t5', 't4']);
    assert.deepEqual(first.body.agent, { id: agent.id, name: 'Ticket helper', deleted: false });
    const second = await get('list', {
      agentId: agent.id,
      query: { limit: '2', cursor: first.body.nextCursor }
    });
    assert.deepEqual(names(second), ['t3', 't2']);
    const last = await get('list', {
      agentId: agent.id,
      query: { limit: '2', cursor: second.body.nextCursor }
    });
    assert.deepEqual(names(last), ['t1']);
    assert.equal(last.body.nextCursor, null);

    const query = { from: '2026-06-02', to: '2026-06-04' };
    assert.deepEqual(names(await get('list', { agentId: agent.id, query })), ['t4', 't3', 't2']);
    assert.deepEqual(
      names(await get('list', { agentId: agent.id, query: { integration: 'crm' } })),
      ['t4', 't2']
    );
    assert.deepEqual(names(await get('list', { agentId: agent.id, query: { result: 'failed' } })), [
      't5'
    ]);
    // A caller with its own days sends times.
    const times = { from: '2026-06-02T12:00:00+02:00', to: '2026-06-04T09:59:59Z' };
    assert.deepEqual(names(await get('list', { agentId: agent.id, query: times })), ['t3', 't2']);
    for (const wrong of [
      { from: '1.6.' },
      { to: '2026-06-02T10:00' },
      { result: 'maybe' },
      { cursor: 'x' }
    ]) {
      assert.equal((await get('list', { agentId: agent.id, query: wrong })).statusCode, 400);
    }
  });

  it('is for administrators, and knows a deleted agent by its record', async () => {
    for (const name of ['list', 'export']) {
      assert.equal((await get(name, { agentId: agent.id, user: ADA })).statusCode, 403, name);
    }
    const unknown = await get('list', { agentId: 'agent_doesnotexist' });
    assert.equal(unknown.statusCode, 404);
    const gone = await newAgent();
    await appendAgentChange({
      agentId: gone.id,
      agentName: 'Gone',
      actsAs: 'agent',
      tool: { id: 't', name: 't' },
      sideEffect: 'write',
      result: 'succeeded'
    });
    await deleteAgentWithData(gone, { repository: getAgentRepository() });
    const res = await get('list', { agentId: gone.id });
    assert.deepEqual(res.body.agent, { id: gone.id, name: 'Gone', deleted: true });
    assert.deepEqual(res.body.items[0].actsAs, { kind: 'agent', name: null });
  });

  it('exports the filtered entries as CSV, with no value a spreadsheet runs', async () => {
    const res = await get('export', { agentId: agent.id, query: { to: '2026-06-02' } });
    assert.match(res.headers['content-type'], /text\/csv/);
    const lines = res.body.trim().split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0], /^ts,agentId,agentName/);
    assert.ok(lines[2].includes("'=Old name"));
    assert.ok(lines[1].includes('Ada Lovelace'));
  });
});

it('a run a restart cut off leaves an entry with an unknown outcome', async () => {
  const agent = await newAgent();
  const run = runOf(agent);
  auditAgentToolCall({
    run,
    toolDef: null,
    toolId: 'jira__add_comment',
    result: 'unknown'
  });
  await settleAgentToolCallRecords();
  const [entry] = await entriesOf(agent);
  assert.deepEqual(
    [entry.result, entry.sideEffect, entry.allowedBy, entry.integration],
    ['unknown', 'unknown', null, null]
  );
});
