// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The chat request of an agent whose plans need approval: tools that do the
 * work are held back until a plan is approved, so the prompt neither tells the
 * model to search in several steps nor that web search is turned off, and no
 * provider-run search is sent.
 *
 * Run: node --test server/tests/agents-plan-approval-request.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../configCache.js';
import mcpClientManager from '../services/mcp/McpClientManager.js';
import a2aClientManager from '../services/a2a/A2aClientManager.js';
import integrationRegistry from '../services/integrations/definitions/IntegrationRegistry.js';
import RequestBuilder from '../services/chat/RequestBuilder.js';
import {
  FIXTURE_OPEN_GROUPS,
  fixtureIntegrations,
  fixtureTool,
  registerFixtureTools,
  unregisterFixtureTools
} from './helpers/integrationToolFixture.js';

mcpClientManager.listAllTools = async () => [];
a2aClientManager.listAllTools = async () => [];

const agentApp = plannedMode => ({
  id: 'planner',
  name: { en: 'Planner' },
  description: { en: 'An agent' },
  system: { en: 'You are an agent.' },
  enabled: true,
  websearch: { enabled: true, enabledByDefault: true, useNativeSearch: true },
  integrations: { crm: {} },
  plannedMode
});

async function prepare(plannedMode, websearchEnabled) {
  const app = agentApp(plannedMode);
  configCache.setCacheEntry('config/features.json', {});
  configCache.setCacheEntry('config/platform.json', { defaultLanguage: 'en' });
  configCache.setCacheEntry('config/groups.json', { groups: { ...FIXTURE_OPEN_GROUPS } });
  configCache.setCacheEntry('config/integrations.json', fixtureIntegrations('crm'));
  configCache.setCacheEntry('config/apps.json', [app]);
  configCache.setCacheEntry('config/models.json', [
    { id: 'm', name: 'M', provider: 'google', enabled: true, default: true, supportsTools: 'auto' }
  ]);
  const builder = new RequestBuilder();
  builder.apiKeyVerifier = { verifyApiKey: async () => ({ success: true, apiKey: 'k' }) };
  const result = await builder.prepareChatRequest({
    appId: app.id,
    modelId: 'm',
    messages: [{ role: 'user', content: 'Who won?' }],
    language: 'en',
    processMessageTemplates: async messages => [
      { role: 'system', content: 'You are an agent.' },
      ...messages
    ],
    user: { id: 'u1', groups: ['users'] },
    chatId: 'chat-plan-approval-request',
    websearchEnabled
  });
  assert.equal(result.success, true, result.error?.message);
  return {
    system: result.data.llmMessages.find(message => message.role === 'system').content,
    native: result.data.llmOptions.nativeWebSearch,
    tools: result.data.tools.map(tool => tool.id)
  };
}

describe('the chat request of an agent whose plans need approval', () => {
  before(async () => {
    await integrationRegistry.ensureLoaded();
    await registerFixtureTools([fixtureTool('crm', { sideEffect: 'read' })]);
  });
  after(() => unregisterFixtureTools());

  it('offers no work and says nothing about web search, on or off', async () => {
    for (const websearchEnabled of [undefined, true, false]) {
      const request = await prepare({ id: 'planner', approvalRequired: true }, websearchEnabled);
      assert.deepEqual(request.tools, []);
      assert.doesNotMatch(request.system, /web search/i);
      assert.equal(request.native, null);
    }
  });

  it('without approval the agent looks around with the tools that read', async () => {
    const request = await prepare({ id: 'planner' });
    assert.ok(request.tools.includes('crm'), request.tools.join(', '));
    assert.match(request.system, /web search/i);
    assert.ok(request.native);
  });
});
