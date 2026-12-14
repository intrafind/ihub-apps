// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A legacy prompt node with a list of `apps` offers none of them as an
 * `app__<id>` tool (`PromptNodeExecutor`, frozen). Before apps as tools were
 * removed (#4024) it did so only inside an Agent Factory run, whose principal
 * names an agent profile; the Agent Factory is removed too (#3773). This pins
 * that neither a user's run nor an agent principal gets an app as a tool.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../configCache.js';
import { PromptNodeExecutor } from '../services/workflow/executors/PromptNodeExecutor.js';
import { fakeLlmClient } from './helpers/fakeLlmClient.js';

const MODEL = {
  id: 'stub-model',
  modelId: 'stub-model',
  provider: 'openai',
  name: { en: 'Stub model' },
  enabled: true,
  default: true,
  supportsTools: true,
  maxOutputTokens: 1024
};
const APP = {
  id: 'faq',
  name: { en: 'FAQ' },
  description: { en: 'Answers questions about the handbook.' },
  enabled: true,
  system: { en: 'Answer.' }
};
const PROFILE = { id: 'legacy-agent', name: { en: 'Legacy agent' }, apps: ['faq'] };

const NODE = {
  id: 'agent',
  type: 'prompt',
  config: { system: 'Use the apps you have.', prompt: 'What does the handbook say?', apps: ['faq'] }
};

const originals = {};
before(() => {
  for (const name of ['getModels', 'getApps', 'getFeatures', 'getAgentProfiles']) {
    originals[name] = configCache[name];
  }
  configCache.getModels = () => ({ data: [MODEL] });
  configCache.getApps = () => ({ data: [APP] });
  configCache.getFeatures = () => ({ skills: false });
  configCache.getAgentProfiles = () => ({ data: [PROFILE] });
});
after(() => Object.assign(configCache, originals));

/** Run the node once and return the tool ids the model was offered. */
async function toolsOffered(user) {
  const offered = [];
  let calls = 0;
  const executor = new PromptNodeExecutor({
    llmClient: fakeLlmClient(async ({ options }) => {
      calls += 1;
      offered.push(...(options?.tools || []).map(tool => tool?.id || tool?.function?.name));
      return {
        content: 'done',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1 }
      };
    })
  });
  const result = await executor.execute(
    NODE,
    { executionId: 'wf-exec-app-tools', data: {}, history: [] },
    { user, executionId: 'wf-exec-app-tools', chatId: 'wf-exec-app-tools', language: 'en' }
  );
  return { result, offered, calls };
}

test('a workflow run registers no app__ tool for a prompt node with apps', async () => {
  const { result, offered, calls } = await toolsOffered({
    id: 'alice',
    groups: ['users'],
    permissions: { apps: new Set(['*']), models: new Set(['*']) }
  });
  assert.notEqual(result.status, 'failed', result.error);
  assert.equal(calls, 1, 'the model was asked once');
  assert.deepEqual(
    offered.filter(id => typeof id === 'string' && id.startsWith('app__')),
    []
  );
});

test('an agent principal (what only the removed Agent Factory started) gets none either', async () => {
  const { result, offered, calls } = await toolsOffered({
    id: 'agent:legacy-agent',
    isAgent: true,
    profileId: PROFILE.id,
    groups: ['authenticated'],
    permissions: { apps: new Set(['*']), models: new Set(['*']) }
  });
  assert.notEqual(result.status, 'failed', result.error);
  assert.equal(calls, 1, 'the model was asked once');
  assert.deepEqual(
    offered.filter(id => typeof id === 'string' && id.startsWith('app__')),
    []
  );
});
