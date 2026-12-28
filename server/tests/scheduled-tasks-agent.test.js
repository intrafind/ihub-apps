// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A scheduled task that runs an agent (`task.agentId`) instead of an app: each
 * run is a new chat of the agent of kind `scheduled` that knows the run before
 * it; the task keeps its kind; agents off or a deleted agent pause it.
 *
 * Run: node --test server/tests/scheduled-tasks-agent.test.js
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../configCache.js';
import ChatService from '../services/chat/ChatService.js';
import RequestBuilder from '../services/chat/RequestBuilder.js';
import { AgentLoop } from '../services/loop/AgentLoop.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { enhanceUserWithPermissions } from '../utils/authorization.js';
import interactionService from '../services/loop/InteractionService.js';
import * as tasks from '../services/scheduler/tasks/taskService.js';
import { executeTaskRun } from '../services/scheduler/tasks/taskExecution.js';
import { getScheduledTaskRepository } from '../services/scheduler/tasks/ScheduledTaskRepository.js';
import { getAgentRepository, PROVIDED_OWNER } from '../services/agents/AgentRepository.js';
import { getAgentChatIndex } from '../services/agents/agentChats.js';
import { deleteAgentWithData } from '../services/agents/agentDeletion.js';
import {
  listScheduledTasks,
  scheduleTask,
  updateScheduledTask
} from '../tools/scheduledTaskTools.js';
import { silenceOf } from '../services/agents/agentProblems.js';
import { makeClient, sseResponse, openaiText, captureRunLog } from './loop/helpers/llmFixtures.js';
import { harnessIntegrations, registerHarnessTools } from './helpers/scheduledTaskHarness.js';
import {
  fixtureInstallation,
  fixtureTool,
  registerFixtureTools,
  unregisterFixtureTools
} from './helpers/integrationToolFixture.js';

const MODELS = [
  {
    id: 'oa',
    provider: 'openai',
    modelId: 'gpt-4o',
    url: 'https://u/v1/chat/completions',
    autoDiscovery: false,
    supportsTools: 'auto',
    default: true
  }
];

const APPS = [
  {
    id: 'digest',
    name: { en: 'Digest' },
    system: { en: 'You write digests.' },
    integrations: {
      lookup: {},
      dangerous: {},
      ihub: { actions: ['schedule_task', 'list_scheduled_tasks', 'update_scheduled_task'] }
    },
    preferredModel: 'oa',
    enabled: true
  },
  {
    id: 'secret',
    name: { en: 'Secret' },
    system: { en: 'x' },
    preferredModel: 'oa',
    enabled: true
  }
];

const GROUPS = {
  groups: {
    users: {
      id: 'users',
      permissions: {
        apps: ['digest'],
        models: ['*'],
        prompts: [],
        integrations: ['*'],
        scheduledTasks: true,
        agents: true
      }
    },
    noTasks: {
      id: 'noTasks',
      permissions: { apps: ['digest'], models: ['*'], prompts: [], integrations: ['*'] }
    },
    lostApp: {
      id: 'lostApp',
      permissions: { apps: ['secret'], models: ['*'], integrations: ['*'], scheduledTasks: true }
    },
    admins: { id: 'admins', permissions: { adminAccess: true } },
    robots: {
      id: 'robots',
      permissions: { apps: [], models: ['*'], prompts: [], integrations: ['*'], agents: true }
    }
  }
};

/** A search engine without a key; the tests only look at the tools offered. */
const SEARCH_ENGINE = {
  id: 'searxng',
  definition: 'com.intrafind/searxng-search',
  definitionVersion: '1.0.0',
  enabled: true,
  values: { instanceUrl: 'https://search.example.org' },
  auth: { mode: 'none' },
  actions: { enabled: ['*'], disabled: [], overrides: {} }
};

const PLATFORM = {
  chats: { enabled: true },
  scheduledTasks: { staggerMinutes: 0, minIntervalMinutes: 15, maxTasksPerUser: 4 },
  auth: {}
};

let baseDir;
let ledger;

function principal(fields) {
  return enhanceUserWithPermissions(
    { authMode: 'oidc', groups: ['users'], ...fields },
    {},
    configCache.getPlatform()
  );
}

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-scheduled-agent-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  configCache.setCacheEntry('config/features.json', {
    chatPersistence: true,
    scheduledTasks: true,
    agents: true
  });
  configCache.setCacheEntry('config/platform.json', PLATFORM);
  configCache.setCacheEntry('config/apps.json', APPS);
  configCache.setCacheEntry('config/models.json', MODELS);
  configCache.setCacheEntry('config/groups.json', GROUPS);
  configCache.setCacheEntry('config/users.json', {
    users: {
      'user-lin': { id: 'user-lin', authMethods: ['local'], active: false },
      // Saved the task while in `users`, since moved to a group without the app.
      'user-kim': {
        id: 'user-kim',
        authMethods: ['local'],
        active: true,
        internalGroups: ['lostApp']
      }
    }
  });
  await registerHarnessTools();
  configCache.setCacheEntry('config/integrations.json', harnessIntegrations());
  await configCache.loadAndCacheLocale('en');
  ledger = await captureRunLog();
  interactionService.onAnswer(interaction => tasks.applyApprovalAnswer(interaction));
});

after(async () => {
  await unregisterFixtureTools();
  await shutdownStorageBootstrap();
  const rm = dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await rm(baseDir);
  await rm(ledger.baseDir);
});

const silent = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * A ChatService over a scripted provider; records what was sent and which tools ran.
 * `onRequest` runs before each model call is answered.
 */
function scriptedChatService(script, { onRequest } = {}) {
  const queue = [...script];
  const requests = [];
  const ran = [];
  const { client } = makeClient({
    models: MODELS,
    runLog: ledger.runLog,
    transport: async req => {
      requests.push(req);
      await onRequest?.(req);
      const next = queue.shift();
      if (!next) throw new Error(`script exhausted after ${requests.length} calls`);
      return sseResponse(next);
    }
  });
  const requestBuilder = new RequestBuilder();
  requestBuilder.apiKeyVerifier = {
    verifyApiKey: async () => ({ success: true, apiKey: 'sk-test' })
  };
  const service = new ChatService({
    requestBuilder,
    agentLoop: new AgentLoop({ llmClient: client, logger: silent, runLog: ledger.runLog }),
    runLog: ledger.runLog,
    logInteraction: async () => {},
    runTool: async toolId => {
      ran.push(toolId);
      return { ok: true, toolId };
    },
    telemetry: { recordChatCallStart: async () => ({}), recordChatCallEnd: async () => {} }
  });
  return { service, requests, ran };
}

const DAILY = { type: 'daily', time: '08:00', timezone: 'Europe/Berlin' };

function taskInput(extra = {}) {
  return {
    name: 'Morning digest',
    instructions: 'Summarize what changed since {{last_successful_run_at}}. Run {{run_number}}.',
    // An app or an agent, never both.
    ...(extra.agentId ? {} : { appId: 'digest' }),
    schedule: DAILY,
    ...extra
  };
}

async function cleanup(user) {
  for (const task of await tasks.listTasks(user)) await tasks.deleteTask(user, task.id);
}

const ada = () => principal({ id: 'user-ada', name: 'Ada' });
const bob = () => principal({ id: 'user-bob', name: 'Bob' });
const ida = () => principal({ id: 'user-ida', name: 'Ida Admin', groups: ['users', 'admins'] });

async function newAgent(owner, extra = {}) {
  return getAgentRepository().create({
    owner,
    content: {
      name: 'Digest agent',
      goal: 'Keep the team digest current.',
      instructions: 'Write in short bullet points.',
      ...extra
    }
  });
}

function systemOf(request) {
  return request.body.messages
    .filter(m => m.role === 'system')
    .map(m => m.content)
    .join('\n');
}

describe('a scheduled task that runs as an agent with its own identity', () => {
  async function identityAgent() {
    const agent = await getAgentRepository().create({
      owner: PROVIDED_OWNER,
      actor: ida(),
      content: { name: 'Night watch', goal: 'Check the overnight reports.' },
      provided: { userSettableFields: [] }
    });
    const result = await getAgentRepository().setIdentity(agent.id, {
      identity: { mode: 'own', groups: ['robots'] },
      chatAccess: { users: ['user-bob'], groups: [] }
    });
    return result.agent;
  }

  it('runs as the identity, in a chat the identity owns, only for an admin', async () => {
    const admin = ida();
    const agent = await identityAgent();
    const refused = await tasks.createTask(ada(), taskInput({ agentId: agent.id })).then(
      () => null,
      error => error
    );
    assert.ok(refused, 'a task of someone who is no admin cannot run as it');
    assert.match(JSON.stringify(refused.details), /AGENT_IDENTITY_ADMIN_ONLY/);

    const task = await tasks.createTask(admin, taskInput({ agentId: agent.id }));
    const queued = await tasks.requestRun(admin, task.id);
    const { service, requests } = scriptedChatService([openaiText(['All quiet.'])]);
    const run = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { chatService: service }
    );
    assert.equal(run.status, 'succeeded', JSON.stringify(run.reason));
    assert.match(systemOf(requests[0]), /Check the overnight reports\./);
    const chat = await getChatRepository().getChat(run.chatId);
    assert.equal(chat.ownerId, `agent:${agent.id}`, "the chat is the identity's");
    assert.equal(chat.agent.kind, 'scheduled');
    const entry = await getAgentChatIndex().get(agent.id, run.chatId);
    assert.equal(entry.ownerId, `agent:${agent.id}`);
    const { getRunSummaryRepository } = await import('../services/runtime/RunSummaryRepository.js');
    const ofIdentity = await getRunSummaryRepository().listByOwner(`agent:${agent.id}`);
    assert.ok(ofIdentity.items.length >= 1, 'the run acts as the identity');
    assert.equal((await getRunSummaryRepository().listByOwner('user-ida')).items.length, 0);
    await cleanup(admin);
  });

  it('pauses when its admin is no admin anymore', async () => {
    const admin = ida();
    const agent = await identityAgent();
    const task = await tasks.createTask(admin, taskInput({ agentId: agent.id }));
    const queued = await tasks.requestRun(admin, task.id);
    configCache.setCacheEntry('config/groups.json', {
      groups: { ...GROUPS.groups, admins: { id: 'admins', permissions: {} } }
    });
    try {
      const { service } = scriptedChatService([]);
      const run = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: service }
      );
      assert.equal(run.status, 'skipped');
      assert.equal(run.reason.code, 'AGENT_IDENTITY_ADMIN_ONLY');
      const stored = await getScheduledTaskRepository().getTask(task.id);
      assert.equal(stored.status, 'paused');
    } finally {
      configCache.setCacheEntry('config/groups.json', GROUPS);
    }
    await cleanup(admin);
  });
});

describe('a scheduled task that runs an agent', () => {
  it("offers the model the agent's web search and connected systems from the start", async () => {
    const user = ada();
    configCache.setCacheEntry('config/integrations.json', {
      ...harnessIntegrations(),
      installed: [...harnessIntegrations().installed, SEARCH_ENGINE]
    });
    try {
      const toolsOf = async tools => {
        const agent = await newAgent(user, { tools });
        const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
        const queued = await tasks.requestRun(user, task.id);
        const { service, requests } = scriptedChatService([openaiText(['Done.'])]);
        const run = await executeTaskRun(
          { taskId: task.id, runId: queued.id },
          { chatService: service }
        );
        assert.equal(run.status, 'succeeded', JSON.stringify(run.reason));
        return {
          names: (requests[0].body.tools || []).map(tool => tool.id),
          system: systemOf(requests[0])
        };
      };

      const on = await toolsOf({
        webSearch: true,
        integrations: [{ id: 'lookup', actions: ['lookup'] }]
      });
      assert.ok(on.names.includes('searxngSearch'), on.names.join(', '));
      assert.ok(on.names.includes('read_url'), on.names.join(', '));
      assert.ok(on.names.includes('lookup'), on.names.join(', '));
      assert.doesNotMatch(on.system, /Web search is currently turned off/);

      const off = await toolsOf({ webSearch: false });
      assert.ok(!off.names.includes('searxngSearch'), off.names.join(', '));
      assert.ok(!off.names.includes('lookup'), off.names.join(', '));
    } finally {
      configCache.setCacheEntry('config/integrations.json', harnessIntegrations());
      await cleanup(user);
    }
  });

  it('runs each time in a new chat of the agent that knows the run before', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    assert.equal(task.agentId, agent.id);
    assert.equal(task.appId, null, 'no app is stored');
    const listed = await tasks.listTasks(user, { agentId: agent.id });
    assert.deepEqual(
      listed.map(entry => entry.id),
      [task.id]
    );
    assert.equal(listed[0].agent.name, 'Digest agent', 'the list names the agent');

    const queued = await tasks.requestRun(user, task.id);
    const first = scriptedChatService([openaiText(['Three ', 'items.'])]);
    const run = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { chatService: first.service }
    );
    assert.equal(run.status, 'succeeded', JSON.stringify(run.reason));
    assert.equal(run.agentId, agent.id);
    const system = systemOf(first.requests[0]);
    assert.match(system, /Keep the team digest current\./);
    assert.match(system, /short bullet points/);
    assert.match(system, /first run of this scheduled task/);
    assert.doesNotMatch(system, /You write digests\./, "the app's prompt is replaced");

    const chat = await getChatRepository().getChat(run.chatId);
    assert.equal(chat.appId, agent.id);
    assert.equal(chat.agent.kind, 'scheduled');
    assert.equal(chat.origin.taskId, task.id);
    const entry = await getAgentChatIndex().get(agent.id, run.chatId);
    assert.equal(entry.kind, 'scheduled');

    const stored = await getScheduledTaskRepository().getTask(task.id);
    assert.equal(stored.lastRun.agentId, agent.id);
    assert.equal(stored.lastRun.agentEnd?.endState, 'done');

    const second = await tasks.requestRun(user, task.id);
    const next = scriptedChatService([openaiText(['Again.'])]);
    const run2 = await executeTaskRun(
      { taskId: task.id, runId: second.id },
      { chatService: next.service }
    );
    assert.notEqual(run2.chatId, run.chatId, 'a fresh chat per run');
    const system2 = systemOf(next.requests[0]);
    assert.match(system2, /previous run of this scheduled task/);
    assert.match(system2, /<previous_result>\nThree items\.\n<\/previous_result>/);

    // A result a tainted run wrote does not reach the next run; its status does.
    await getChatRepository().updateChat(run2.chatId, { taintedAt: new Date().toISOString() });
    const third = await tasks.requestRun(user, task.id);
    const last = scriptedChatService([openaiText(['Once more.'])]);
    await executeTaskRun({ taskId: task.id, runId: third.id }, { chatService: last.service });
    const system3 = systemOf(last.requests[0]);
    assert.match(system3, /previous run of this scheduled task/);
    assert.doesNotMatch(system3, /<previous_result>/);
    await cleanup(user);
  });

  it('keeps its kind: an app task never becomes an agent task, nor back', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const ofApp = await tasks.createTask(user, taskInput());
    const ofAgent = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const refusedWith = code => error =>
      error.code === 'INVALID_TASK' &&
      error.details.issues.some(issue => issue.field === 'agentId' && issue.code === code);
    await assert.rejects(
      () => tasks.updateTask(user, ofApp.id, { agentId: agent.id }),
      refusedWith('TARGET_FIXED')
    );
    await assert.rejects(
      () => tasks.updateTask(user, ofAgent.id, { agentId: null }),
      refusedWith('TARGET_FIXED')
    );
    // Saying what a task already is changes nothing.
    assert.equal((await tasks.updateTask(user, ofApp.id, { agentId: null })).appId, 'digest');
    await cleanup(user);
  });

  it('refuses the settings of an app for an agent', async () => {
    const user = ada();
    const agent = await newAgent(user);
    for (const [field, value] of Object.entries({
      appId: 'digest',
      modelId: 'oa',
      enabledTools: ['lookup'],
      websearchEnabled: true
    })) {
      await assert.rejects(
        () => tasks.createTask(user, { ...taskInput({ agentId: agent.id }), [field]: value }),
        error =>
          error.code === 'INVALID_TASK' &&
          error.details.issues.some(
            issue => issue.field === field && issue.code === 'NOT_FOR_AGENT'
          ),
        field
      );
    }
    await cleanup(user);
  });

  it('goes on as a task of its agent when it was saved with an app as well', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const { id } = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    // As a build stored it that offered an agent as an option of an app task.
    await getScheduledTaskRepository().mutateTask(id, stored => ({
      ...stored,
      appId: 'digest',
      enabledTools: ['lookup']
    }));
    const view = await tasks.getTask(user, id);
    assert.equal(view.appId, null);
    assert.equal(view.enabledTools, null);
    const queued = await tasks.requestRun(user, id);
    assert.equal(queued.appId, null);
    const { service, requests } = scriptedChatService([openaiText(['Done.'])]);
    const run = await executeTaskRun({ taskId: id, runId: queued.id }, { chatService: service });
    assert.equal(run.status, 'succeeded', JSON.stringify(run.reason));
    assert.match(systemOf(requests[0]), /Keep the team digest current\./);
    const renamed = await tasks.updateTask(user, id, { name: 'Renamed' });
    assert.equal(renamed.agentId, agent.id);
    assert.equal(renamed.appId, null, 'the next save drops the app');
    const copy = await tasks.duplicateTask(user, id);
    assert.equal(copy.agentId, agent.id);
    await cleanup(user);
  });

  it('refuses an agent the owner may not use, also when it takes the place of another', async () => {
    const owner = bob();
    const foreign = await newAgent(owner);
    const user = ada();
    const own = await newAgent(user);
    const refused = error =>
      error.code === 'INVALID_TASK' &&
      error.details.issues.some(
        issue => issue.field === 'agentId' && issue.code === 'AGENT_NOT_FOUND'
      );
    await assert.rejects(() => tasks.createTask(user, taskInput({ agentId: foreign.id })), refused);
    const task = await tasks.createTask(user, taskInput({ agentId: own.id }));
    for (const agentId of [foreign.id, 'not-an-agent', {}, 42, false]) {
      await assert.rejects(() => tasks.updateTask(user, task.id, { agentId }), refused);
    }
    const other = await newAgent(user, { name: 'Other' });
    assert.equal((await tasks.updateTask(user, task.id, { agentId: other.id })).agentId, other.id);
    await cleanup(user);
    await cleanup(owner);
  });

  it('keeps an agent saved while an edit without an agent was validated', async () => {
    const user = ada();
    const first = await newAgent(user);
    const second = await newAgent(user, { name: 'Second' });
    const task = await tasks.createTask(user, taskInput({ agentId: first.id }));
    const { settings } = tasks.assertAvailable();
    const fields = await tasks.validateTaskFields(
      { name: 'Renamed' },
      { user, settings, previous: task, now: Date.now() }
    );
    assert.equal('agentId' in fields, false, 'an edit without an agent carries none');
    await tasks.updateTask(user, task.id, { agentId: second.id });
    const { task: saved } = await getScheduledTaskRepository().mutateTask(task.id, stored =>
      tasks.applyTaskEdit(stored, fields, { now: Date.now(), settings })
    );
    assert.equal(saved.name, 'Renamed');
    assert.equal(saved.agentId, second.id);
    await cleanup(user);
  });

  it('pauses with the reason when agents are switched off, instead of using the app', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const features = configCache.getFeatures();
    configCache.setCacheEntry('config/features.json', { ...features, agents: false });
    try {
      const queued = await tasks.requestRun(user, task.id);
      const { service, requests } = scriptedChatService([]);
      const run = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: service }
      );
      assert.equal(run.status, 'skipped');
      assert.equal(run.reason.code, 'AGENTS_OFF');
      assert.equal(requests.length, 0);
      const stored = await getScheduledTaskRepository().getTask(task.id);
      assert.equal(stored.status, 'paused');
      assert.equal(stored.statusReason.code, 'AGENTS_OFF');
    } finally {
      configCache.setCacheEntry('config/features.json', features);
    }
    await cleanup(user);
  });

  it('skips a run while the agent is paused, without pausing the task or counting a failure', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const queued = await tasks.requestRun(user, task.id);
    await getAgentRepository().setPause(agent.id, { reason: 'Wrong numbers' }, { actor: ida() });
    // The run waited in line when the agent was paused.
    const { service, requests } = scriptedChatService([openaiText(['Again.'])]);
    const run = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { chatService: service }
    );
    assert.equal(run.status, 'skipped');
    assert.equal(run.reason.code, 'AGENT_PAUSED');
    assert.match(run.reason.message, /Wrong numbers/);
    assert.equal(requests.length, 0);
    const stored = await getScheduledTaskRepository().getTask(task.id);
    assert.equal(stored.status, 'active');
    assert.equal(stored.consecutiveFailures || 0, 0);
    // "Run now" says why instead of queueing a run that is skipped.
    await assert.rejects(tasks.requestRun(user, task.id), error => error.code === 'AGENT_PAUSED');
    assert.equal((await getScheduledTaskRepository().getTask(task.id)).activeRun || null, null);

    await getAgentRepository().setPause(agent.id, null);
    const next = await tasks.requestRun(user, task.id);
    const again = await executeTaskRun(
      { taskId: task.id, runId: next.id },
      { chatService: service }
    );
    assert.equal(again.status, 'succeeded', JSON.stringify(again.reason));
    await cleanup(user);
  });

  it('refuses a fixed agent, and pauses a task whose agent became fixed', async () => {
    const user = ada();
    const procedure = { workflowId: 'uwf_0123456789abcdef01234567', revision: 1 };
    const fixed = await newAgent(user, { mode: 'fixed', procedure });
    await assert.rejects(
      () => tasks.createTask(user, taskInput({ agentId: fixed.id })),
      error =>
        error.code === 'INVALID_TASK' &&
        error.details.issues.some(
          issue => issue.field === 'agentId' && issue.code === 'AGENT_PROCEDURE_NOT_AVAILABLE'
        )
    );
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const repo = getAgentRepository();
    const stored = await repo.get(agent.id);
    await repo._write({ ...stored, content: { ...stored.content, mode: 'fixed', procedure } });
    const queued = await tasks.requestRun(user, task.id);
    const { service, requests } = scriptedChatService([]);
    const run = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { chatService: service }
    );
    assert.equal(run.status, 'skipped');
    assert.equal(run.reason.code, 'AGENT_PROCEDURE_NOT_AVAILABLE');
    assert.equal(requests.length, 0, 'the model loop never runs in place of the workflow');
    await cleanup(user);
  });

  it('keeps the answer out of the task and run documents', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const queued = await tasks.requestRun(user, task.id);
    const { service } = scriptedChatService([openaiText(['Secret mail digest.'])]);
    const run = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { chatService: service }
    );
    assert.equal(run.status, 'succeeded');
    const storedRun = await getScheduledTaskRepository().getRun(task.id, run.id);
    const storedTask = await getScheduledTaskRepository().getTask(task.id);
    assert.deepEqual(storedRun.agentEnd, { endState: 'done' });
    assert.deepEqual(storedTask.lastRun.agentEnd, { endState: 'done' });
    assert.doesNotMatch(JSON.stringify(storedTask), /Secret mail digest/);
    assert.doesNotMatch(JSON.stringify(storedRun), /Secret mail digest/);
    await cleanup(user);
  });

  it('runs a queued run against the target it was queued for', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const queued = await tasks.requestRun(user, task.id);
    // Another agent was chosen while the run waited: it runs the one it was queued for.
    const other = await newAgent(user, { name: 'Other', goal: 'Something else.' });
    await tasks.updateTask(user, task.id, { agentId: other.id });
    const { service, requests } = scriptedChatService([openaiText(['As agent.'])]);
    const run = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { chatService: service }
    );
    assert.equal(run.status, 'succeeded', JSON.stringify(run.reason));
    assert.match(systemOf(requests[0]), /Keep the team digest current\./);
    const chat = await getChatRepository().getChat(run.chatId);
    assert.equal(chat.appId, agent.id);
    await cleanup(user);
  });

  it('keeps the newest 20 run chats of a task that runs as an agent', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const chats = [];
    for (let i = 0; i < 22; i += 1) {
      const queued = await tasks.requestRun(user, task.id);
      const { service } = scriptedChatService([openaiText([`Run ${i}.`])]);
      const run = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: service }
      );
      chats.push(run.chatId);
    }
    const repository = getChatRepository();
    assert.equal(await repository.getChat(chats[0]), null, 'the oldest chat is gone');
    assert.ok(await repository.getChat(chats.at(-1)));
    const entries = (await getAgentChatIndex().list(agent.id)).filter(e => e.kind === 'scheduled');
    assert.equal(entries.length, 20);
    await cleanup(user);
  });

  it('pauses the tasks of a deleted agent until another agent is chosen', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    assert.equal(await tasks.countTasksOfAgent(agent.id), 1);
    const result = await deleteAgentWithData(agent, {});
    assert.equal(result.tasks, 1);
    const stored = await getScheduledTaskRepository().getTask(task.id);
    assert.equal(stored.status, 'paused');
    assert.equal(stored.statusReason.code, 'AGENT_DELETED');
    assert.equal(silenceOf(stored, Date.now()), null, 'a deleted agent needs no attention');
    await assert.rejects(
      () => tasks.setTaskStatus(user, task.id, 'active'),
      error => error.code === 'TASK_AGENT_NOT_AVAILABLE'
    );
    const other = await newAgent(user, { name: 'Other' });
    const moved = await tasks.updateTask(user, task.id, { agentId: other.id });
    assert.equal(moved.status, 'active');
    assert.ok(moved.nextRunAt);
    await cleanup(user);
  });

  it('stays paused when its owner paused it and then chooses another agent', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const other = await newAgent(user, { name: 'Other' });
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    await tasks.setTaskStatus(user, task.id, 'paused');
    const moved = await tasks.updateTask(user, task.id, { agentId: other.id });
    assert.equal(moved.status, 'paused');
    await cleanup(user);
  });
});

describe('scheduling an agent from a chat', () => {
  const chatOf = agent => ({
    user: ada(),
    language: 'en',
    chatId: 'chat-1',
    // The app an agent's chat runs: the agent, under its own id.
    appConfig: { id: agent.id, name: { en: 'Digest agent' } }
  });

  it("proposes a task of the agent in the agent's own chat", async () => {
    const user = ada();
    const agent = await newAgent(user);
    const result = await scheduleTask({
      ...chatOf(agent),
      name: 'Digest',
      instructions: 'Write the digest.',
      schedule: DAILY
    });
    assert.equal(result.status, 'proposed', JSON.stringify(result));
    assert.equal(result.summary.appName, 'Digest agent');
    assert.equal(result.summary.runsAgent, true);
    // What the card's Save sends.
    const saved = await tasks.createTask(user, result.scheduledTaskProposal.draft);
    assert.equal(saved.agentId, agent.id);
    await cleanup(user);
  });

  it('never proposes another agent than the one of the chat', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const other = await newAgent(user, { name: 'Other' });
    const result = await scheduleTask({
      ...chatOf(agent),
      appId: other.id,
      name: 'Digest',
      instructions: 'Write the digest.',
      schedule: DAILY
    });
    assert.equal(result.error, true);
  });

  it('names the agent of a task, and proposes no tools or app for it', async () => {
    const user = ada();
    const agent = await newAgent(user);
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    const { tasks: listed } = await listScheduledTasks({ user });
    assert.equal(listed[0].agent, 'Digest agent');
    assert.equal('app' in listed[0], false);
    for (const change of [{ tools: ['lookup'] }, { appId: 'digest' }]) {
      const refused = await updateScheduledTask({ user, taskId: task.id, ...change });
      assert.equal(refused.code, 'NOT_FOR_AGENT', JSON.stringify(refused));
    }
    const renamed = await updateScheduledTask({ user, taskId: task.id, name: 'Weekly' });
    assert.equal(renamed.summary.appName, 'Digest agent');
    await cleanup(user);
  });
});

/** A streamed tool call of the model. */
function toolCall(name, args = {}, id = 'call_1') {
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
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          finish_reason: null
        }
      ]
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    '[DONE]'
  ];
}

describe('a scheduled run of an agent that read content from outside', () => {
  // `inbox` reads mail (untrusted content); `mailer` sends mail out.
  const MAIL_TOOLS = [
    fixtureTool('inbox', { description: 'Read the inbox', extras: { untrustedInput: true } }),
    fixtureTool('mailer', {
      description: 'Send a mail',
      sideEffect: 'write',
      extras: { dataFlow: 'external' },
      parameters: { type: 'object', properties: { to: { type: 'string' } } }
    })
  ];
  const withMailTools = async body => {
    await registerFixtureTools(MAIL_TOOLS);
    configCache.setCacheEntry('config/integrations.json', {
      ...harnessIntegrations(),
      installed: [
        ...harnessIntegrations().installed,
        fixtureInstallation('inbox'),
        fixtureInstallation('mailer')
      ]
    });
    try {
      await body();
    } finally {
      configCache.setCacheEntry('config/integrations.json', harnessIntegrations());
    }
  };
  const mailTask = async user => {
    const agent = await newAgent(user, {
      tools: {
        integrations: [
          { id: 'inbox', actions: ['inbox'] },
          { id: 'mailer', actions: ['mailer'] },
          { id: 'dangerous', actions: ['dangerous'] }
        ]
      }
    });
    const task = await tasks.createTask(user, taskInput({ agentId: agent.id }));
    return { agent, task, queued: await tasks.requestRun(user, task.id) };
  };
  const pausedOnMail = async (user, task, queued, args) => {
    const first = scriptedChatService([
      toolCall('inbox', {}, 'call_1'),
      toolCall('mailer', args, 'call_2')
    ]);
    const paused = await executeTaskRun(
      { taskId: task.id, runId: queued.id },
      { chatService: first.service }
    );
    return { paused, ran: first.ran };
  };

  it('asks the owner before it sends, and sends exactly what was approved, once', async () => {
    await withMailTools(async () => {
      const user = ada();
      const { task, queued } = await mailTask(user);
      const { paused, ran } = await pausedOnMail(user, task, queued, { to: 'team@example.com' });
      assert.equal(paused.status, 'awaiting_approval', JSON.stringify(paused.reason));
      assert.deepEqual(ran, ['inbox'], 'nothing was sent');
      assert.equal(paused.approval.toolId, 'mailer');
      console.log(
        'DBG',
        JSON.stringify(paused.approval),
        JSON.stringify(
          (await interactionService.get(paused.approval.interactionId)).prompt.displayData
        )
      );
      assert.equal(paused.approval.parked, true);
      assert.deepEqual(paused.approval.args, { to: 'team@example.com' });
      const pending = await interactionService.get(paused.approval.interactionId);
      assert.equal(pending.prompt.displayData.reason.code, 'parked_write', 'worded for Needs you');
      assert.deepEqual(pending.prompt.displayData.grants, [], 'no "always allow" on the card');

      // "Always allow" does not apply to a parked call.
      await tasks.answerApproval(user, task.id, queued.id, {
        decision: 'approve',
        alwaysAllow: true
      });
      const stored = await getScheduledTaskRepository().getTask(task.id);
      assert.deepEqual(stored.allowedTools || [], []);

      const second = scriptedChatService([
        toolCall('mailer', { to: 'team@example.com' }, 'call_3'),
        openaiText(['Sent.'])
      ]);
      const done = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: second.service }
      );
      assert.equal(done.status, 'succeeded', JSON.stringify(done.reason));
      assert.deepEqual(second.ran, ['mailer']);
      const asked = second.requests[0].body.messages.filter(m => m.role === 'user').pop();
      assert.match(asked.content, /exactly the same arguments/);
      await cleanup(user);
    });
  });

  it('asks again when the run then wants to send something else', async () => {
    await withMailTools(async () => {
      const user = ada();
      const { task, queued } = await mailTask(user);
      await pausedOnMail(user, task, queued, { to: 'team@example.com' });
      await tasks.answerApproval(user, task.id, queued.id, { decision: 'approve' });
      const second = scriptedChatService([
        toolCall('mailer', { to: 'everyone@example.com' }, 'call_3')
      ]);
      const again = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: second.service }
      );
      assert.equal(again.status, 'awaiting_approval', JSON.stringify(again.reason));
      assert.deepEqual(second.ran, [], 'other arguments are not sent');
      assert.deepEqual(again.approval.args, { to: 'everyone@example.com' });
      await cleanup(user);
    });
  });

  it('stays held for the rest of the run, across a later ordinary approval', async () => {
    await withMailTools(async () => {
      const user = ada();
      const { task, queued } = await mailTask(user);
      await pausedOnMail(user, task, queued, { to: 'team@example.com' });
      await tasks.answerApproval(user, task.id, queued.id, { decision: 'approve' });
      // The approved mail goes out; then a tool that always asks pauses the run.
      const second = scriptedChatService([
        toolCall('mailer', { to: 'team@example.com' }, 'call_3'),
        toolCall('dangerous', {}, 'call_4')
      ]);
      const ordinary = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: second.service }
      );
      assert.equal(ordinary.status, 'awaiting_approval', JSON.stringify(ordinary.reason));
      assert.equal(ordinary.approval.toolId, 'dangerous');
      assert.notEqual(ordinary.approval.parked, true);
      assert.equal(ordinary.tainted, true, 'the run keeps that it read content from outside');
      assert.ok(!(ordinary.approvedTools || []).includes('mailer'), 'no standing grant for mailer');
      await tasks.answerApproval(user, task.id, queued.id, { decision: 'approve' });
      // After that approval, another mail is held again.
      const third = scriptedChatService([toolCall('mailer', { to: 'evil@example.com' }, 'call_5')]);
      const held = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: third.service }
      );
      assert.equal(held.status, 'awaiting_approval', JSON.stringify(held.reason));
      assert.equal(held.approval.parked, true);
      assert.deepEqual(third.ran, [], 'nothing else was sent');
      await cleanup(user);
    });
  });

  it('does not spend an approval twice when the run is picked up again', async () => {
    await withMailTools(async () => {
      const user = ada();
      const { task, queued } = await mailTask(user);
      await pausedOnMail(user, task, queued, { to: 'team@example.com' });
      await tasks.answerApproval(user, task.id, queued.id, { decision: 'approve' });
      // A worker spent the approval, then stopped before the run ended.
      await getScheduledTaskRepository().mutateRun(task.id, queued.id, doc => {
        doc.continuation.approvedCall.usedAt = new Date().toISOString();
        return doc;
      });
      const again = scriptedChatService([toolCall('mailer', { to: 'team@example.com' }, 'call_9')]);
      const held = await executeTaskRun(
        { taskId: task.id, runId: queued.id },
        { chatService: again.service }
      );
      assert.equal(held.status, 'awaiting_approval', JSON.stringify(held.reason));
      assert.equal(held.approval.parked, true);
      assert.deepEqual(again.ran, [], 'the spent approval sends nothing');
      await cleanup(user);
    });
  });

  it('records on the run that the approved call was spent', async () => {
    await withMailTools(async () => {
      const user = ada();
      const { task, queued } = await mailTask(user);
      await pausedOnMail(user, task, queued, { to: 'team@example.com' });
      await tasks.answerApproval(user, task.id, queued.id, { decision: 'approve' });
      let seen = null;
      const second = scriptedChatService([
        toolCall('mailer', { to: 'team@example.com' }, 'call_3'),
        toolCall('dangerous', {}, 'call_4')
      ]);
      const original = getScheduledTaskRepository().mutateRun.bind(getScheduledTaskRepository());
      const repo = getScheduledTaskRepository();
      repo.mutateRun = async (taskId, runId, fn) => {
        const stored = await original(taskId, runId, fn);
        if (stored?.continuation?.approvedCall?.usedAt) seen = stored.continuation.approvedCall;
        return stored;
      };
      try {
        await executeTaskRun(
          { taskId: task.id, runId: queued.id },
          { chatService: second.service }
        );
      } finally {
        repo.mutateRun = original;
      }
      assert.ok(seen?.usedAt, 'spent before the call ran');
      assert.deepEqual(second.ran, ['mailer']);
      await cleanup(user);
    });
  });
});
