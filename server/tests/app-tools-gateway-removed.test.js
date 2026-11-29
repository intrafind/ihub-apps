// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Apps as tools were removed for agents too: the gateway the legacy
 * PromptNodeExecutor still imports offers no app and refuses every call, for
 * any principal, including a bare agent principal without permissions.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getAppAsTools,
  invokeAppTool,
  stripAppToolsForAgent
} from '../services/chat/appToolsGateway.js';

const BARE_AGENT = { id: 'agent:a1', isAgent: true };
const ADMIN = { id: 'root', groups: ['admins'], permissions: { apps: new Set(['*']) } };

describe('the removed app tools gateway', () => {
  it('offers no app as a tool', async () => {
    assert.deepEqual(await getAppAsTools(['platform', 'chat'], 'en'), []);
  });

  it('refuses a call to an app tool, for a bare agent principal and an admin', async () => {
    for (const user of [BARE_AGENT, ADMIN, undefined]) {
      const result = await invokeAppTool({
        toolId: 'app__platform',
        args: { message: 'hello' },
        user,
        chatId: 'chat-1'
      });
      assert.equal(result.error, true);
      assert.match(result.message, /no longer/);
    }
  });

  it('rejects an id that is not an app tool', async () => {
    await assert.rejects(() => invokeAppTool({ toolId: 'webSearch' }), /Invalid app tool id/);
  });

  it('drops app tools from a tool list and leaves a list without them as it is', () => {
    const tools = [{ id: 'webSearch' }, { id: 'app__platform' }];
    assert.deepEqual(stripAppToolsForAgent(tools, BARE_AGENT), [{ id: 'webSearch' }]);
    const plain = [{ id: 'webSearch' }];
    assert.equal(stripAppToolsForAgent(plain, ADMIN), plain);
  });
});
