// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A goal run that paused (a clarification, a tool approval) keeps its goal
 * when the answer continues it: the answer carries no goal, so the turn takes
 * it from the question that started the paused run (`metadata.goal`).
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../../configCache.js';
import { resumeGoal } from '../../services/chat/chatTurnStart.js';

const realFeatures = configCache.getFeatures;
afterEach(() => {
  configCache.getFeatures = realFeatures;
});

const MESSAGES = [
  { id: 'q0', role: 'user', content: 'Earlier, with another goal', metadata: { goal: {} } },
  { id: 'a0', role: 'assistant', content: 'Done.', runId: 'chat_old' },
  {
    id: 'q1',
    role: 'user',
    content: 'List the three largest suppliers.',
    metadata: { goal: { doneWhen: 'each has a source' } }
  },
  { id: 'a1', role: 'assistant', content: 'Which region?', runId: 'chat_paused' }
];

function draftOf({
  paused = { runId: 'chat_paused' },
  agent = { id: 'agt_1' },
  messages = MESSAGES
} = {}) {
  return {
    goal: null,
    agent,
    request: { chatId: 'chat-1', message: { role: 'user', content: 'Europe.' } },
    answeredClarification: paused,
    approvals: { pausedTurn: null },
    repository: { getMessages: async () => ({ messages }) }
  };
}

test('an answer to a paused goal run continues it with the goal of its question', async () => {
  configCache.getFeatures = () => ({ goalRuns: true });
  const draft = draftOf();
  assert.equal(await resumeGoal(draft), null);
  assert.equal(draft.goal.text, 'List the three largest suppliers.');
  assert.equal(draft.goal.doneWhen, 'each has a source');
});

test('a tool approval of a paused goal run keeps the goal too', async () => {
  configCache.getFeatures = () => ({ goalRuns: true });
  const draft = draftOf({ paused: null });
  draft.approvals.pausedTurn = { runId: 'chat_paused', interactionId: 'i1' };
  await resumeGoal(draft);
  assert.equal(draft.goal.doneWhen, 'each has a source');
});

test('no goal outside an agent chat, with the feature off, or for a run that had none', async () => {
  configCache.getFeatures = () => ({ goalRuns: true });
  const plain = draftOf({ agent: null });
  await resumeGoal(plain);
  assert.equal(plain.goal, null);

  const noGoal = draftOf({
    messages: [
      { id: 'q1', role: 'user', content: 'Plain question' },
      { id: 'a1', role: 'assistant', content: 'Which region?', runId: 'chat_paused' }
    ]
  });
  await resumeGoal(noGoal);
  assert.equal(noGoal.goal, null, 'the goal of an earlier run is not taken over');

  configCache.getFeatures = () => ({ goalRuns: false });
  const off = draftOf();
  await resumeGoal(off);
  assert.equal(off.goal, null);
});
