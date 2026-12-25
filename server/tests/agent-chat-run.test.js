// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A message to an agent chat runs through the normal chat route (feature
 * `agents`): the turn runs the app assembled from the agent, carries the agent
 * grants for the chat like any chat of its owner. Nobody but the owner reaches
 * the agent, and with the feature off nobody does.
 *
 * The real routes and services run over a filesystem store; the model is the
 * stub of the personal-app harness.
 *
 * Run: node --test server/tests/agent-chat-run.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { getAgentRepository } from '../services/agents/AgentRepository.js';
import { handOffToWorkflow, prepareTurn, principalRefOf } from '../services/chat/chatTurnStart.js';
import {
  FEATURES,
  STAFF_APP,
  chatBody,
  groupsWith,
  setConfig,
  startUserAppsHarness
} from './helpers/userAppsHarness.js';

let harness;

/**
 * The turn a message started. A 202 answers before the turn runs in memory,
 * so the test waits for it; otherwise it would land in the next test.
 */
async function startedTurn() {
  const deadline = Date.now() + 5000;
  while (harness.turns.length === 0) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the turn');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return harness.turns.at(-1);
}

const agentConfig = (features = {}) =>
  setConfig({
    features: { ...FEATURES, agents: true, ...features },
    groups: groupsWith({ users: { agents: true } })
  });

before(async () => {
  harness = await startUserAppsHarness();
});
after(() => harness.stop());
beforeEach(async () => {
  await harness.reset();
  agentConfig();
});

async function newAgent(ownerName = 'anna') {
  const owner = harness.user(ownerName);
  return getAgentRepository().create({
    owner,
    content: {
      name: 'Weekly report',
      goal: 'Summarise the week of agent-goal-marker-4c2',
      instructions: '',
      model: 'oa',
      tools: {},
      skills: false,
      mode: 'free',
      delegation: 'normal'
    }
  });
}

const postChat = (name, appId, chatId = randomUUID()) =>
  harness.as(name).post(`/api/apps/${appId}/chat/${chatId}`).send(chatBody());

describe('a message to an agent chat', () => {
  it('runs the agent for its owner, with the agent’s instructions and chat grants', async () => {
    const agent = await newAgent();
    const res = await postChat('anna', agent.id);
    assert.equal(res.status, 200, res.text);
    const turn = await startedTurn();
    assert.equal(turn.prep.app.id, agent.id);
    assert.ok(JSON.stringify(turn.prep.llmMessages).includes('agent-goal-marker-4c2'));
    assert.equal(turn.toolApproval.chatGrants, true);
    // The run belongs to the agent: its id and version are on the run context.
    assert.equal(turn.spec.context.agentId, agent.id);
    assert.equal(turn.spec.context.agentVersion, 1);
  });

  it('answers everyone else, and the owner with the feature off, the 404 of an unknown app', async () => {
    const agent = await newAgent();
    for (const name of ['ben', 'root', 'benDelegated', 'client']) {
      assert.equal((await postChat(name, agent.id)).status, 404, name);
    }
    agentConfig({ agents: false });
    assert.equal((await postChat('anna', agent.id)).status, 404);
    assert.equal(harness.turns.length, 0);
  });

  it('reads the agent app on GET /api/apps/{agentId} for the owner only', async () => {
    const agent = await newAgent();
    const own = await harness.as('anna').get(`/api/apps/${agent.id}`);
    assert.equal(own.status, 200, own.text);
    assert.equal(own.body.id, agent.id);
    assert.deepEqual(own.body.agent, { id: agent.id, version: 1, mode: 'free' });
    assert.equal(own.body.system, undefined);
    assert.equal((await harness.as('ben').get(`/api/apps/${agent.id}`)).status, 404);
  });
});

describe('a paused agent', () => {
  const pause = agent =>
    getAgentRepository().setPause(
      agent.id,
      { reason: 'It writes wrong tickets' },
      { actor: { id: 'root', name: 'Root' } }
    );

  it('takes no message, says why, and takes one again once resumed', async () => {
    const agent = await newAgent();
    await pause(agent);
    const refused = await postChat('anna', agent.id);
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.body.code, 'AGENT_PAUSED');
    assert.match(refused.body.detail, /It writes wrong tickets/);
    assert.equal(harness.turns.length, 0);

    const app = await harness.as('anna').get(`/api/apps/${agent.id}`);
    assert.equal(app.body.agent.paused.reason, 'It writes wrong tickets');
    assert.equal(app.body.agent.paused.pausedBy, undefined, 'not by whom');

    await getAgentRepository().setPause(agent.id, null);
    assert.equal((await postChat('anna', agent.id)).status, 200);
    await startedTurn();
  });

  it('takes none either while turns do not use the run service', async () => {
    setConfig({
      platform: { runs: { chatOnRunService: false } },
      features: { ...FEATURES, agents: true },
      groups: groupsWith({ users: { agents: true } })
    });
    const agent = await newAgent();
    await pause(agent);
    assert.equal((await postChat('anna', agent.id)).status, 409);
    assert.equal(harness.turns.length, 0);
  });

  it('refuses a waiting turn, a follow-up and Run again when they are prepared', async () => {
    const agent = await newAgent();
    const chatId = randomUUID();
    assert.equal((await postChat('anna', agent.id, chatId)).status, 200);
    await startedTurn();
    await pause(agent);
    const user = harness.user('anna');
    for (const extra of [
      { storedQuestion: true },
      { wake: { type: 'followup' } },
      { runAgain: { runId: 'run-1' } }
    ]) {
      const outcome = await prepareTurn(
        {
          chatId,
          appId: agent.id,
          modelId: 'oa',
          message: { id: 'm2', role: 'user', content: 'Go on' },
          messages: [{ id: 'm2', role: 'user', content: 'Go on' }],
          language: 'en',
          origin: 'person',
          client: {},
          principalRef: principalRefOf(user),
          ...extra
        },
        { user, getLocalizedError: async key => key, settleClarifications: async () => null }
      );
      assert.equal(outcome.refusal?.code, 'AGENT_PAUSED', JSON.stringify(extra));
    }
  });
});

describe('an agent with a fixed procedure', () => {
  async function fixedAgent() {
    const agent = await newAgent();
    return getAgentRepository().update(
      agent.id,
      current => ({
        ...current.content,
        mode: 'fixed',
        procedure: { workflowId: 'uwf_0123456789abcdef01234567', revision: 2 }
      }),
      { actor: harness.user('anna') }
    );
  }

  it('hands the message to its workflow, never to the model', async () => {
    const agent = await fixedAgent();
    const res = await postChat('anna', agent.id);
    // Personal workflows are off in this fixture: the workflow is not there to run.
    assert.equal(res.status, 400, res.text);
    assert.match(res.text, /no longer available/);
    assert.equal(harness.turns.length, 0);
  });

  it('refuses a rebuilt turn, a wake, Run again and a resume after a connect', async () => {
    const procedure = { workflowId: 'uwf_0123456789abcdef01234567', revision: 2 };
    const cases = [
      { request: { storedQuestion: true } },
      { request: { wake: { type: 'followup' } } },
      { request: { runAgain: { runId: 'run-1' } } },
      { request: {}, connectResume: { record: { id: 'resume-1' } } }
    ];
    for (const extra of cases) {
      const outcome = await handOffToWorkflow({ agent: { procedure }, ...extra });
      assert.equal(outcome?.refusal?.code, 'AGENT_PROCEDURE_NOT_AVAILABLE', JSON.stringify(extra));
    }
  });

  it('refuses to work until done', async () => {
    agentConfig({ goalRuns: true });
    const agent = await fixedAgent();
    const res = await harness
      .as('anna')
      .post(`/api/chats/${randomUUID()}/messages`)
      .send({
        appId: agent.id,
        message: { role: 'user', content: 'Go', messageId: `m-${randomUUID()}` },
        goal: {}
      });
    assert.equal(res.status, 400, res.text);
    assert.equal(res.body.code, 'GOAL_NOT_AVAILABLE');
    assert.equal(harness.turns.length, 0);
  });
});

describe('work until done (feature goalRuns)', () => {
  const postMessage = (name, appId, extra = {}, content = 'List the three largest suppliers.') =>
    harness
      .as(name)
      .post(`/api/chats/${randomUUID()}/messages`)
      .send({
        appId,
        message: { role: 'user', content, messageId: `m-${randomUUID()}` },
        ...extra
      });

  it('runs the turn with the goal loop, the message being the goal', async () => {
    agentConfig({ goalRuns: true });
    const agent = await newAgent();
    const res = await postMessage('anna', agent.id, { goal: { doneWhen: 'each has a source' } });
    assert.ok([200, 202].includes(res.status), res.text);
    const turn = await startedTurn();
    // The agent's to-do list, then the goal loop.
    assert.deepEqual(
      turn.extraSeams.map(seam => seam.name),
      ['todo', 'finish-run', 'goal']
    );
    assert.equal(turn.goalRun, true);
    // The stored question keeps the condition, so the chat shows it and a job rebuilds it.
    assert.deepEqual(turn.persistence.message, {
      metadata: { goal: { doneWhen: 'each has a source' } }
    });
  });

  it('is refused with GOAL_NOT_AVAILABLE when off, outside an agent chat, or without text', async () => {
    const agent = await newAgent();
    const off = await postMessage('anna', agent.id, { goal: {} });
    assert.equal(off.status, 400, off.text);
    assert.equal(off.body.code, 'GOAL_NOT_AVAILABLE');

    agentConfig({ goalRuns: true });
    const empty = await postMessage('anna', agent.id, { goal: {} }, '   ');
    assert.equal(empty.status, 400, empty.text);

    const plain = await postMessage('anna', STAFF_APP, { goal: {} });
    assert.equal(plain.status, 400, plain.text);
    assert.equal(plain.body.code, 'GOAL_NOT_AVAILABLE');
    assert.equal(harness.turns.length, 0);
  });

  it('a message without a goal runs no goal loop, only the to-do list', async () => {
    agentConfig({ goalRuns: true });
    const agent = await newAgent();
    const res = await postMessage('anna', agent.id);
    assert.ok([200, 202].includes(res.status), res.text);
    const turn = await startedTurn();
    assert.deepEqual(
      (turn.extraSeams ?? []).map(seam => seam.name),
      ['todo', 'finish-run']
    );
    assert.equal(turn.goalRun, undefined);
  });
});
