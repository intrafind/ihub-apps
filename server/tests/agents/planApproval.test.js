// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The approval of an agent's plan in its chat: `plan_set` is held before any
 * workflow run exists; the person approves it (also as they changed it), asks
 * for changes, which go back to the agent in the same chat, or cancels it.
 * Where nobody can answer, the plan's run asks by itself.
 *
 * Run: node --test server/tests/agents/planApproval.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-plan-approval-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../../utils/authorization.js');
const { getChatRepository } = await import('../../services/chat/ChatRepository.js');
const { getAgentRepository } = await import('../../services/agents/AgentRepository.js');
const { getAgentChatIndex } = await import('../../services/agents/agentChats.js');
const { endOfPlanRun, resetPlanRepairs, runPlanTool } =
  await import('../../services/agents/planTools.js');
const { planApprovalSeam, checkEditedPlan, planAnswerPayload, noteDeclinedPlan } =
  await import('../../services/agents/planApproval.js');
const { peekRunEnd, rememberRunEnd, resetRunEnds, noteAgentRunStarted, settleAgentRun } =
  await import('../../services/agents/agentRunEnd.js');
const { planApprovalFor } = await import('../../services/run/seamProfiles.js');
const { loopStartOf } = await import('../../services/run/hosts/ChatHost.js');
const { settleChatApprovals } = await import('../../services/chat/chatToolApproval.js');
const { InteractionService } = await import('../../services/loop/InteractionService.js');
const { RunLog } = await import('../../services/loop/RunLog.js');
const { DEFAULT_PLAN_LIMITS } = await import('../../services/workflow/v2/planLimits.js');
const { default: installedIntegrationService } =
  await import('../../services/integrations/InstalledIntegrationService.js');
const { getIntegrationToolsForApp } =
  await import('../../services/integrations/integrationTools.js');
const { isLegacyExecution } = await import('../../services/workflow/legacyInventory.js');
const { ExecutionRegistry } = await import('../../services/workflow/ExecutionRegistry.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated'] };
const deps = { limits: DEFAULT_PLAN_LIMITS };

let platform;
const principal = user =>
  enhanceUserWithPermissions({ ...user, groups: [...user.groups] }, {}, platform);

const PLAN = Object.freeze({
  doneCriteria: ['Names three suppliers'],
  steps: [
    {
      id: 'research',
      title: 'Find suppliers',
      kind: 'agent',
      instructions: 'Search',
      tools: ['web-search']
    },
    { id: 'write', title: 'Compare them', kind: 'agent', instructions: 'Write', uses: ['research'] }
  ]
});

async function plannedChat(
  chatId,
  planApproval = { required: true, coversLaterChanges: true },
  tools = { webSearch: true }
) {
  const agent = await getAgentRepository().create({
    owner: ADA,
    content: {
      name: 'Scout',
      goal: 'Find suppliers',
      tools,
      mode: 'planned',
      planApproval
    }
  });
  const repository = getChatRepository();
  await repository.ensureChat({
    chatId,
    ownerId: ADA.id,
    identityMode: 'default',
    appId: agent.id,
    title: chatId
  });
  return { agent, chat: await repository.getChat(chatId) };
}

/** The seam with a recorder for what it raises. */
function seamFor(chatId, { approved = false, toolsForApp } = {}) {
  const raised = [];
  const refused = [];
  const seam = planApprovalSeam({
    chatId,
    app: undefined,
    user: principal(ADA),
    raise: async (info, _ctx, policy) => {
      raised.push({ args: info.args, ...policy.card.displayData });
      return { id: 'int-1' };
    },
    isApproved: () => approved,
    onRefused: result => refused.push(result),
    deps: { ...deps, ...(toolsForApp ? { toolsForApp } : {}) }
  });
  return { seam, raised, refused };
}

const planCall = args => ({
  toolDef: { id: 'plan_set', passthrough: true },
  toolId: 'plan_set',
  name: 'plan_set',
  call: { id: 'call-1' },
  args
});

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
  resetRunEnds();
  configCache.setCacheEntry('config/features.json', { agents: true, agentPlannedMode: true });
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

describe('the plan approval seam', () => {
  it('holds a valid plan for the person and pauses the turn', async () => {
    const { chat } = await plannedChat('chat-hold');
    const { seam, raised } = seamFor(chat.id);
    const held = await seam.preTool({ runId: 'run-hold' }, planCall(PLAN));
    assert.equal(held.terminate.status, 'paused');
    assert.equal(held.terminate.finishReason, 'approval');
    assert.equal(raised.length, 1);
    assert.deepEqual(raised[0].args, PLAN);
    assert.deepEqual(
      raised[0].plan.tools.map(tool => tool.id),
      ['web-search']
    );
    assert.equal(raised[0].plan.coversLaterChanges, true);
    assert.ok(raised[0].plan.estimate.tokens > 0);
  });

  it('names the actions of a connected system as a person knows them', async t => {
    const jira = { id: 'jira', definition: 'com.intrafind/jira', enabled: true };
    t.mock.method(installedIntegrationService, 'get', id => (id === 'jira' ? jira : null));
    const toolOf = (action, actionTitle) => ({
      id: `jira__${action}`,
      _integration: { instanceId: 'jira', instanceName: 'Jira', action, actionTitle }
    });
    const installed = [toolOf('search', 'Search issues'), toolOf('delete', 'Delete issue')];
    const { chat } = await plannedChat('chat-names', undefined, {
      webSearch: true,
      integrations: [{ id: 'jira', actions: ['search'] }]
    });
    const { seam, raised } = seamFor(chat.id, {
      // The app's bindings decide, as in a real chat.
      toolsForApp: async app =>
        getIntegrationToolsForApp(app, installed, {
          user: { id: ADA.id, permissions: { integrations: new Set(['*']) } }
        })
    });
    await seam.preTool({ runId: 'run-names' }, planCall(PLAN));
    const shown = raised[0].plan.tools.find(tool => tool.id === 'jira:search');
    assert.match(shown.title, /Search issues/);
    assert.equal(
      raised[0].plan.tools.some(tool => tool.id === 'jira:delete'),
      false
    );
  });

  it('hands a plan that is not valid back to the agent and asks nobody', async () => {
    const { chat } = await plannedChat('chat-hold-invalid');
    const { seam, raised, refused } = seamFor(chat.id);
    const back = await seam.preTool({ runId: 'run-invalid' }, planCall({ steps: [] }));
    assert.equal(back.terminate, undefined);
    assert.equal(JSON.parse(back.message.content).code, 'PLAN_INVALID');
    assert.equal(raised.length, 0);
    assert.equal(refused.length, 1);
  });

  it('lets the approved plan through and leaves other tools alone', async () => {
    const { seam } = seamFor('chat-any', { approved: true });
    const info = planCall(PLAN);
    assert.equal(await seam.preTool({}, info), null);
    assert.equal(info.planApproved, true);
    assert.equal(await seam.preTool({}, { toolDef: { id: 'other' } }), null);
  });

  it('is there only for an agent whose plans need approval, where a person can answer', () => {
    const params = { chatId: 'c', user: principal(ADA), buildLogData: () => ({}) };
    const app = { id: 'a', plannedMode: { approvalRequired: true } };
    assert.ok(planApprovalFor({ ...params, app, approval: {} }));
    assert.equal(planApprovalFor({ ...params, app, approval: { headless: true } }), null);
    assert.equal(planApprovalFor({ ...params, app: { id: 'a' }, approval: {} }), null);
  });
});

describe('an approved plan', () => {
  it('starts without asking again, and one nobody approved asks in its run', async () => {
    const { chat } = await plannedChat('chat-start');
    const stepsOf = async approved => {
      let steps;
      await runPlanTool(
        'plan_set',
        {
          ...PLAN,
          user: principal(ADA),
          chatId: chat.id,
          language: 'en',
          _chatStored: true,
          _planApproved: approved
        },
        { run: { runId: `run-${approved}` } },
        {
          ...deps,
          workflowRunner: async params => {
            steps = params._plan.workflow.steps.map(step => step.id);
            return 'ok';
          }
        }
      );
      return steps;
    };
    assert.deepEqual(await stepsOf(true), ['start', 'research', 'write', 'plan-check']);
    assert.deepEqual(await stepsOf(false), [
      'start',
      'plan-approval',
      'research',
      'write',
      'plan-check'
    ]);
  });

  it('may use only the tools the card offered', async () => {
    const shown = { args: PLAN, plan: { tools: [{ id: 'web-search' }], maxSteps: 27 } };
    const edited = structuredClone(PLAN);
    edited.steps[0].title = 'Find five suppliers';
    const ok = await checkEditedPlan(edited, shown);
    assert.equal(ok.ok, true);
    assert.equal(ok.args.steps[0].title, 'Find five suppliers');
    assert.deepEqual(ok.changed, ['plan']);
    assert.deepEqual((await checkEditedPlan(structuredClone(PLAN), shown)).changed, []);
    edited.steps[0].tools = ['jira:delete'];
    const refused = await checkEditedPlan(edited, shown);
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /Find five suppliers/);
  });
});

describe('the answer to a plan', () => {
  async function waitingPlan(t, chatId, { toolId = 'plan_set', plan } = {}) {
    const svc = new InteractionService({
      runLog: new RunLog({ forceEnabled: true, getPlatformConfig: () => ({}) })
    });
    t.after(() => svc.stop?.());
    const interaction = await svc.raise({
      runId: 'chat-00000000-0000-4000-8000-000000000001',
      kind: 'approval',
      origin: 'tool',
      prompt: {
        message: 'Approve the plan',
        inputType: 'confirm',
        displayData: { toolId, args: PLAN, ...(plan ? { plan } : {}) }
      },
      policy: { timeoutMs: 60_000 },
      source: { chatId, toolCallId: 'call-1', toolId }
    });
    const updates = [];
    const settle = approvalResponse =>
      settleChatApprovals({
        chatId,
        user: { id: ADA.id, permissions: {} },
        chat: {
          toolApproval: {
            grants: [],
            pending: {
              interactionId: interaction.id,
              call: { id: 'call-1', name: toolId, toolId, args: PLAN },
              transcript: [
                {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    { id: 'call-1', type: 'function', function: { name: toolId, arguments: '{}' } }
                  ]
                },
                { role: 'tool', tool_call_id: 'call-1', name: toolId, content: '{}' }
              ]
            }
          }
        },
        lastMessage: {
          role: 'user',
          approvalResponse: { interactionId: interaction.id, ...approvalResponse }
        },
        repository: { updateChat: async (_id, patch) => updates.push(patch) },
        interactionService: svc,
        authorizeInteraction: async () => true
      });
    return { settle, updates, svc, interaction };
  }
  const card = { tools: [{ id: 'web-search' }], maxSteps: 27 };

  it('goes on in the same chat with what to change', async t => {
    const { settle } = await waitingPlan(t, 'chat-changes', { plan: card });
    const { refusal, resume } = await settle({ decision: 'changes' });
    assert.equal(refusal, null);
    assert.equal(resume.outcome, 'changes');
    const start = loopStartOf({
      llmMessages: [
        { role: 'user', content: 'Compare suppliers' },
        { role: 'user', content: 'Only suppliers from Europe' }
      ],
      toolApproval: { resume },
      stream: { emit() {} }
    });
    const [pending] = start.resume.pendingCalls;
    assert.match(JSON.stringify(pending), /PLAN_CHANGES_REQUESTED/);
    assert.match(JSON.stringify(pending), /Only suppliers from Europe/);
    // The agent sees the plan it is to change.
    assert.match(JSON.stringify(start.messages), /Find suppliers/);
  });

  it('keeps what to change when the approval ran out meanwhile', async t => {
    const { settle, svc, interaction } = await waitingPlan(t, 'chat-changes-late', { plan: card });
    await svc.cancel(interaction.id);
    const { resume } = await settle({ decision: 'changes' });
    assert.equal(resume.outcome, 'changes');
  });

  it('does not run a plan approved after the approval ran out', async t => {
    const { settle, svc, interaction } = await waitingPlan(t, 'chat-approve-late', { plan: card });
    await svc.cancel(interaction.id);
    const { resume } = await settle({ decision: 'approve' });
    assert.equal(resume.outcome, 'expired');
  });

  it('is taken as changes only for a plan', async t => {
    const { settle } = await waitingPlan(t, 'chat-changes-tool', { toolId: 'dangerous' });
    const { refusal, resume } = await settle({ decision: 'changes' });
    assert.ok(refusal || !resume);
  });

  it('runs the plan as the person changed it, and refuses one that cannot run', async t => {
    const { settle, updates } = await waitingPlan(t, 'chat-edited', { plan: card });
    const edited = structuredClone(PLAN);
    edited.steps[0].tools = ['jira:delete'];
    const { refusal } = await settle({ decision: 'approve', args: edited });
    assert.equal(refusal.code, 'INVALID_APPROVAL_RESPONSE');
    assert.equal(updates.length, 0, 'the plan still waits');
    edited.steps[0].tools = [];
    edited.steps[0].title = 'Ask the buyers';
    const { resume } = await settle({ decision: 'approve', args: edited });
    assert.equal(resume.outcome, 'approved');
    assert.equal(resume.args.steps[0].title, 'Ask the buyers');
  });

  it('tells the agent what the person decided', () => {
    const changes = planAnswerPayload('changes', [
      { role: 'user', content: [{ type: 'text', text: ' Shorter ' }] }
    ]);
    assert.equal(changes.code, 'PLAN_CHANGES_REQUESTED');
    assert.equal(changes.requestedChanges, 'Shorter');
    assert.equal(planAnswerPayload('rejected').code, 'PLAN_NOT_APPROVED');
    assert.equal(planAnswerPayload('expired').code, 'PLAN_NOT_APPROVED');
  });
});

describe('how the run of an agent with a plan ends', () => {
  it('is no change for a cancelled plan', () => {
    const call = { toolId: 'plan_set' };
    noteDeclinedPlan('run-no', { outcome: 'rejected', call });
    assert.equal(peekRunEnd('run-no').endState, 'no_change');
    noteDeclinedPlan('run-changes', { outcome: 'changes', call });
    assert.equal(peekRunEnd('run-changes'), null);
  });

  it('is never done for a plan that failed or was stopped', () => {
    assert.equal(endOfPlanRun({ status: 'failed' }).endState, 'needs_attention');
    assert.equal(endOfPlanRun({ status: 'cancelled' }).endState, 'no_change');
    assert.equal(endOfPlanRun({ status: 'completed' }), null);
  });

  it('is open while the plan waits, and while a new turn runs', async () => {
    const { agent, chat } = await plannedChat('chat-ends');
    const index = getAgentChatIndex();
    const end = { endState: 'done', result: 'x', open: [] };
    rememberRunEnd('run-paused', end);
    await settleAgentRun({ chat, runId: 'run-paused', status: 'paused', content: '' });
    assert.notEqual((await index.get(agent.id, chat.id)).endState, 'done');
    rememberRunEnd('run-done', end);
    await settleAgentRun({ chat, runId: 'run-done', status: 'success', content: 'x' });
    assert.equal((await index.get(agent.id, chat.id)).endState, 'done');
    await noteAgentRunStarted(chat);
    assert.equal((await index.get(agent.id, chat.id)).endState ?? null, null);
  });

  it('is a run of the new engine from its start, never a legacy one', async () => {
    const registry = new ExecutionRegistry();
    registry.register('wf-exec-plan-1', {
      userId: ADA.id,
      workflowId: 'agent-plan-a1',
      workflowName: 'Plan',
      status: 'running',
      engine: 'v2',
      startedAt: new Date().toISOString()
    });
    const [execution] = await registry.getByUser(ADA.id);
    assert.equal(isLegacyExecution(execution, new Map()), false);
  });
});
