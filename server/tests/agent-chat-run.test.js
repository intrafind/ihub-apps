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
import {
  FEATURES,
  chatBody,
  groupsWith,
  setConfig,
  startUserAppsHarness
} from './helpers/userAppsHarness.js';

let harness;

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
    const turn = harness.turns.at(-1);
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
    assert.deepEqual(own.body.agent, { id: agent.id, version: 1 });
    assert.equal(own.body.system, undefined);
    assert.equal((await harness.as('ben').get(`/api/apps/${agent.id}`)).status, 404);
  });
});
