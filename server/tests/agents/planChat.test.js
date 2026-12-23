// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Planned mode in the chat of an agent (slice G "G4"): the chat offers
 * `plan_set` with the tools the steps may name, and only tools that read
 * before the plan; a plan that is not valid comes back to the model, which
 * may repair it twice before it goes on without a plan; a valid plan starts
 * as a planned workflow run in the chat; the passthrough seam hands a refused
 * call back to the model without ending the turn. With the feature off the
 * agent works in free mode.
 *
 * Run: node --test server/tests/agents/planChat.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-plan-chat-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../../utils/authorization.js');
const { getChatRepository } = await import('../../services/chat/ChatRepository.js');
const { getAgentRepository } = await import('../../services/agents/AgentRepository.js');
const { getToolsForApp, beforeThePlan } = await import('../../services/tools/appTools.js');
const { runPlanTool, resetPlanRepairs, MAX_PLAN_REPAIRS } =
  await import('../../services/agents/planTools.js');
const { assembleAgentApp } = await import('../../services/run/assemble/fromAgent.js');
const { passthroughSeam } = await import('../../services/loop/seams/passthroughSeam.js');
const { DEFAULT_PLAN_LIMITS } = await import('../../services/workflow/v2/planLimits.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated'] };

let platform;

function principal(user) {
  return enhanceUserWithPermissions({ ...user, groups: [...user.groups] }, {}, platform);
}

async function newAgent({ mode = 'planned', planApproval } = {}) {
  return getAgentRepository().create({
    owner: ADA,
    content: {
      name: 'Scout',
      goal: 'Find suppliers',
      tools: { webSearch: true },
      mode,
      ...(planApproval ? { planApproval } : {})
    }
  });
}

async function agentChat(agent, chatId) {
  const repository = getChatRepository();
  const chat = await repository.ensureChat({
    chatId,
    ownerId: ADA.id,
    identityMode: 'default',
    appId: agent.id,
    title: chatId
  });
  return repository.getChat(chat.id);
}

const PLAN = Object.freeze({
  doneCriteria: ['Names three suppliers'],
  steps: [
    {
      id: 'research',
      title: 'Find suppliers',
      kind: 'agent',
      instructions: 'Search',
      tools: ['web-search']
    }
  ]
});

function setFeatures(features) {
  configCache.setCacheEntry('config/features.json', { agents: true, ...features });
}

before(async () => {
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  platform = { defaultLanguage: 'en', aiAcknowledgement: { enabled: false } };
  configCache.setCacheEntry('config/platform.json', platform);
  configCache.setCacheEntry('config/models.json', [
    { id: 'house-model', enabled: true, modelType: 'chat', default: true }
  ]);
});

after(async () => {
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  resetPlanRepairs();
  setFeatures({ agentPlannedMode: true });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: [], models: ['house-model'], agents: true }
        }
      }
    })
  );
});

describe('the chat of an agent in planned mode', () => {
  it('offers plan_set instead of the to-do list, and only tools that read', async () => {
    const agent = await newAgent();
    const app = {
      id: agent.id,
      tools: [],
      plannedMode: { id: agent.id, content: { tools: agent.content.tools } }
    };
    const tools = await getToolsForApp(app, 'en', { user: principal(ADA), chatId: 'chat-1' });
    const ids = tools.map(tool => tool.id);
    assert.ok(ids.includes('plan_set'));
    assert.ok(!ids.includes('todo_write'));
    assert.ok(
      tools.every(tool => tool.sideEffect === 'read'),
      ids.join(', ')
    );
    const planSet = tools.find(tool => tool.id === 'plan_set');
    assert.equal(planSet.passthrough, true);
    assert.match(planSet.description, /Tools an agent step can name: web-search\./);

    setFeatures({ agentPlannedMode: false });
    const off = await getToolsForApp(app, 'en', { user: principal(ADA), chatId: 'chat-1' });
    assert.ok(!off.some(tool => tool.id === 'plan_set'));
    assert.ok(off.some(tool => tool.id === 'todo_write'));
  });

  it('offers only tools that read also when a rule denies plan_set', () => {
    const tools = [
      { id: 'read_chat', sideEffect: 'read' },
      { id: 'crm_update', sideEffect: 'write' }
    ];
    const planned = { plannedMode: { id: 'agt' } };
    assert.deepEqual(
      beforeThePlan(planned, tools).map(tool => tool.id),
      ['read_chat'],
      'no plan_set offered, as when a rule denies it'
    );
    assert.equal(beforeThePlan({}, tools).length, 2, 'an agent that decides its own steps');
  });

  it('holds back what does the work while the plan needs approval', async () => {
    const tools = [
      'plan_set',
      'finish_run',
      'search_chats',
      'read_chat',
      'chat_files_read',
      'knowledge_search',
      'activate_skill',
      'web-search',
      'brave_search',
      'read_url',
      'crm:list',
      'delegate',
      'workflow:report'
    ].map(id => ({ id, sideEffect: 'read' }));
    tools.push({ id: 'ask_user', sideEffect: 'read', requiresUserInput: true });
    const kept = beforeThePlan({ plannedMode: { id: 'agt', approvalRequired: true } }, tools);
    assert.deepEqual(
      kept.map(tool => tool.id),
      [
        'plan_set',
        'finish_run',
        'search_chats',
        'read_chat',
        'chat_files_read',
        'knowledge_search',
        'activate_skill',
        'ask_user'
      ]
    );
    assert.equal(
      beforeThePlan({ plannedMode: { id: 'agt' } }, tools).length,
      tools.length,
      'without approval the agent looks around with every tool that reads'
    );
  });

  it('marks the chat of an agent whose plans need approval, and says so in its prompt', async () => {
    const assembled = async (planApproval, mode) =>
      assembleAgentApp(await newAgent({ mode, planApproval }), {
        owner: principal(ADA),
        catalog: { integrations: [] }
      }).app;
    const asks = await assembled({ required: true, coversLaterChanges: true });
    assert.equal(asks.plannedMode.approvalRequired, true);
    assert.match(asks.system.en, /For every task, also one of a single step, call plan_set/);
    assert.doesNotMatch(asks.system.en, /A question you can answer at once/);
    assert.doesNotMatch(asks.system.en, /call finish_run/);

    const runs = await assembled({ required: false, coversLaterChanges: true });
    assert.equal(runs.plannedMode.approvalRequired, undefined);
    assert.match(runs.system.en, /A question you can answer at once/);
    assert.match(
      runs.system.en,
      /## How you end\n.*when you make no plan, always call finish_run first/
    );
    assert.match(runs.system.en, /blocked or needs_attention when you could not do it/);
  });

  it('is told to plan in its prompt while the feature is on', async () => {
    const agent = await newAgent();
    const assembled = () =>
      assembleAgentApp(agent, { owner: principal(ADA), catalog: { integrations: [] } }).app;
    const on = assembled();
    assert.ok(on.plannedMode);
    assert.match(on.system.en, /call plan_set with the whole plan/);
    setFeatures({ agentPlannedMode: false });
    const off = assembled();
    assert.equal(off.plannedMode, undefined);
    assert.match(off.system.en, /todo_write/);
  });
});

describe('plan_set in the chat', () => {
  const call = (chat, args, runner, user = ADA) =>
    runPlanTool(
      'plan_set',
      { ...args, user: principal(user), chatId: chat.id, language: 'en', _chatStored: true },
      { run: { runId: `run-${chat.id}` } },
      { limits: DEFAULT_PLAN_LIMITS, workflowRunner: runner }
    );

  it('starts a valid plan as a planned workflow run in the chat', async () => {
    const agent = await newAgent({ planApproval: { required: true, coversLaterChanges: true } });
    const chat = await agentChat(agent, 'chat-plan-start');
    const started = [];
    const result = await call(chat, PLAN, async params => {
      started.push(params);
      return 'The plan ran.';
    });
    assert.equal(result, 'The plan ran.');
    assert.equal(started.length, 1);
    const [params] = started;
    assert.equal(params.passthrough, true);
    assert.equal(params.chatId, chat.id);
    assert.equal(params._chatStored, true);
    assert.equal(params.user.id, ADA.id);
    assert.equal(params._plan.context.agentId, agent.id);
    assert.equal(params._plan.context.approval.required, true);
    assert.deepEqual(
      params._plan.workflow.steps.map(step => step.id),
      ['start', 'plan-approval', 'research', 'plan-check']
    );
  });

  it('hands an invalid plan back to the model, and gives up after the repairs', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, 'chat-plan-invalid');
    const never = async () => assert.fail('an invalid plan never starts');
    const bad = { doneCriteria: ['x'], steps: [{ id: 'a', title: 'A', kind: 'agent' }] };
    for (let attempt = 1; attempt <= MAX_PLAN_REPAIRS; attempt += 1) {
      const refused = await call(chat, bad, never);
      assert.equal(refused.passthroughRefused, true);
      assert.equal(refused.result.code, 'PLAN_INVALID');
      assert.ok(refused.result.errors.some(error => error.pointer === '/steps/0/instructions'));
    }
    const fallback = await call(chat, bad, never);
    assert.equal(fallback.result.code, 'PLAN_FALLBACK');
    assert.equal(fallback.result.fallback, true);
  });

  it('counts a plan that cannot become steps toward giving up', async () => {
    const agent = await newAgent();
    const chat = await agentChat(agent, 'chat-plan-steps');
    const never = async () => assert.fail('a plan that cannot become steps never starts');
    // Valid as a plan, but deeper than these limits allow once it is steps.
    const limits = { ...DEFAULT_PLAN_LIMITS, maxDepth: 0 };
    const send = () =>
      runPlanTool(
        'plan_set',
        { ...PLAN, user: principal(ADA), chatId: chat.id, language: 'en', _chatStored: true },
        { run: { runId: `run-${chat.id}` } },
        { limits, workflowRunner: never }
      );
    for (let attempt = 1; attempt <= MAX_PLAN_REPAIRS; attempt += 1) {
      assert.equal((await send()).result.code, 'PLAN_INVALID');
    }
    assert.equal((await send()).result.code, 'PLAN_FALLBACK');
  });

  it('refuses a plan too long to show whole for approval, and never cuts it', async () => {
    const agent = await newAgent({ planApproval: { required: true, coversLaterChanges: true } });
    const chat = await agentChat(agent, 'chat-plan-long');
    const never = async () => assert.fail('a plan the owner cannot see whole never starts');
    const steps = Array.from({ length: 57 }, (_, i) => ({
      id: `s${i}`,
      title: `${i} ${'t'.repeat(115)}`,
      kind: 'agent',
      instructions: 'x',
      tools: ['web-search']
    }));
    const doneCriteria = Array.from({ length: 10 }, (_, i) => `${i} ${'c'.repeat(490)}`);
    const refused = await runPlanTool(
      'plan_set',
      { doneCriteria, steps, user: principal(ADA), chatId: chat.id, language: 'en' },
      { run: { runId: `run-${chat.id}` } },
      { limits: { ...DEFAULT_PLAN_LIMITS, maxSteps: 60 }, workflowRunner: never }
    );
    assert.equal(refused.result.code, 'PLAN_INVALID');
    assert.match(refused.result.message, /too long to show for approval/);
  });

  it('is refused for an agent in free mode, for another person, and with the feature off', async () => {
    const free = await newAgent({ mode: 'free' });
    const freeChat = await agentChat(free, 'chat-plan-free');
    const never = async () => assert.fail('nothing starts');
    const freeResult = await call(freeChat, PLAN, never);
    assert.equal(freeResult.result.code, 'NOT_AVAILABLE');

    const agent = await newAgent();
    const chat = await agentChat(agent, 'chat-plan-other');
    const other = await call(chat, PLAN, never, GRACE);
    assert.equal(other.code, 'NOT_AVAILABLE');

    setFeatures({ agentPlannedMode: false });
    const off = await call(chat, PLAN, never);
    assert.equal(off.result.code, 'NOT_AVAILABLE');

    const close = await runPlanTool('plan_close_step', {
      stepId: 'research',
      user: principal(ADA),
      chatId: chat.id
    });
    assert.equal(close.code, 'NOT_AVAILABLE');
  });
});

describe('the passthrough seam', () => {
  it('hands a refused call back to the model and does not end the turn', async () => {
    const refused = [];
    const seam = passthroughSeam({
      execute: async () => ({ passthroughRefused: true, result: { error: true, code: 'X' } }),
      onRefused: result => refused.push(result)
    });
    const handled = await seam.preTool(
      {},
      {
        toolDef: { id: 'plan_set', passthrough: true },
        toolId: 'plan_set',
        name: 'plan_set',
        call: { id: 'call-1' }
      }
    );
    assert.equal(handled.handled, true);
    assert.equal(handled.terminate, undefined);
    assert.equal(handled.message.role, 'tool');
    assert.equal(handled.message.tool_call_id, 'call-1');
    assert.deepEqual(JSON.parse(handled.message.content), { error: true, code: 'X' });
    assert.deepEqual(refused, [{ error: true, code: 'X' }]);
  });
});
