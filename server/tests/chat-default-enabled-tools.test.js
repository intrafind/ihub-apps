// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat request that names no `enabledTools` (an API call) starts from the
 * app's defaults when a binding is available only (`enabledByDefault: false`),
 * and is not narrowed at all when no binding is. Covers the step in
 * RequestBuilder.prepareChatRequest that hands the defaults to the tool loader.
 */

import { jest } from '@jest/globals';

const mockApps = [
  {
    id: 'mixed',
    name: { en: 'Mixed' },
    system: { en: 'You are a helpful assistant.' },
    integrations: {
      drawio: {},
      jira: { enabledByDefault: false },
      nextcloud: { enabledByDefault: true },
      iassistant: { actions: ['ask'] }
    }
  },
  {
    id: 'all-on',
    name: { en: 'All on' },
    system: { en: 'You are a helpful assistant.' },
    integrations: { jira: {}, nextcloud: {} }
  },
  {
    id: 'searches',
    name: { en: 'Searches' },
    system: { en: 'You are a helpful assistant.' },
    websearch: { enabled: true, enabledByDefault: true }
  },
  {
    id: 'open-to-all',
    name: { en: 'Open to all' },
    system: { en: 'You are a helpful assistant.' },
    skills: ['docx'],
    skillSettings: { enabled: true },
    websearch: { enabled: true, enabledByDefault: true, allowModelsWithoutTools: true }
  }
];
mockApps.push({
  id: 'no-file-tools',
  name: { en: 'No file tools' },
  system: { en: 'You are a helpful assistant.' },
  toolApproval: { rules: { deny: ['tool:chat_files_*'] } }
});
const mockModels = [
  { id: 'm', provider: 'iassistant-conversation', supportsTools: 'auto', default: true },
  { id: 'plain', provider: 'iassistant-conversation', supportsTools: 'none' }
];

const getToolsForApp = jest.fn(async () => []);

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getApps: () => ({ data: mockApps }),
    getModels: () => ({ data: mockModels }),
    getPlatform: () => ({ data: {} }),
    getFeatures: () => ({})
  }
}));
jest.unstable_mockModule('../adapters/index.js', () => ({
  createCompletionRequest: async () => ({ url: 'http://example.test', method: 'POST', body: {} })
}));
jest.unstable_mockModule('../services/tools/appTools.js', () => ({ getToolsForApp }));
jest.unstable_mockModule('../services/tools/webSearchResolver.js', () => ({
  resolveAppNativeWebSearch: () => false,
  isWebSearchAvailableTo: () => false,
  nativeSearchTakesTools: () => true,
  READ_URL_TOOL_ID: 'read_url'
}));

const { default: RequestBuilder } = await import('../services/chat/RequestBuilder.js');

const request = overrides => ({
  messages: [{ role: 'user', content: 'hi' }],
  language: 'en',
  processMessageTemplates: async messages => messages,
  res: null,
  clientRes: null,
  chatId: 'chat-test',
  user: { id: 'u', groups: [], permissions: { models: new Set(['m', 'plain']) } },
  ...overrides
});

/** The `enabledTools` the tool loader received for the last request. */
const enabledToolsSeen = () => getToolsForApp.mock.calls.at(-1)[2].enabledTools;

describe('prepareChatRequest without enabledTools', () => {
  beforeEach(() => getToolsForApp.mockClear());

  test('starts from the app defaults when a binding is available only', async () => {
    await new RequestBuilder().prepareChatRequest(request({ appId: 'mixed' }));
    expect(enabledToolsSeen()).toEqual(['drawio', 'nextcloud', 'iassistant']);
  });

  test('does not narrow an app without an available-only binding', async () => {
    await new RequestBuilder().prepareChatRequest(request({ appId: 'all-on' }));
    expect(enabledToolsSeen()).toBeUndefined();
  });

  test('leaves a list the chat sent alone', async () => {
    await new RequestBuilder().prepareChatRequest(
      request({ appId: 'mixed', enabledTools: ['jira'] })
    );
    expect(enabledToolsSeen()).toEqual(['jira']);
  });

  test('a model without tools answers without them where the app allows it', async () => {
    const { data, error } = await new RequestBuilder().prepareChatRequest(
      request({
        appId: 'open-to-all',
        modelId: 'plain',
        processMessageTemplates: async messages => [
          { role: 'system', content: 'Help.' },
          ...messages
        ]
      })
    );
    expect(error).toBeUndefined();
    expect(data.model.id).toBe('plain');
    expect(getToolsForApp).not.toHaveBeenCalled();
    expect(data.llmMessages[0].content).toMatch(/cannot search the web/);
  });

  test('a model without tools gets an app without any skill, global ones included', async () => {
    let promptApp;
    await new RequestBuilder().prepareChatRequest(
      request({
        appId: 'open-to-all',
        modelId: 'plain',
        processMessageTemplates: async (messages, app) => {
          promptApp = app;
          return messages;
        }
      })
    );
    expect(promptApp.skillSettings.enabled).toBe(false);
    expect(promptApp.skills).toEqual([]);
  });

  test('shortens a large table only where the app may calculate with it', async () => {
    const content = `a;b\n${'1;2\n'.repeat(8000)}`;
    const excerptFor = async appId => {
      let file;
      await new RequestBuilder().prepareChatRequest(
        request({
          appId,
          messages: [
            {
              role: 'user',
              content: 'Sum?',
              fileData: [{ fileId: 'f1', fileName: 'a.csv', content }]
            }
          ],
          processMessageTemplates: async messages => {
            file = messages[0].fileData[0];
            return messages;
          }
        })
      );
      return file.excerpt;
    };
    expect(await excerptFor('all-on')).toMatch(/Only the beginning/);
    expect(await excerptFor('no-file-tools')).toBeUndefined();
  });

  test('tells the model that it cannot search when nothing can search', async () => {
    const { data, error } = await new RequestBuilder().prepareChatRequest(
      request({
        appId: 'searches',
        processMessageTemplates: async messages => [
          { role: 'system', content: 'Help.' },
          ...messages
        ]
      })
    );
    expect(error).toBeUndefined();
    const system = data.llmMessages.find(message => message.role === 'system').content;
    expect(system).toMatch(/cannot search the web/);
    expect(system).not.toMatch(/web search is available/);
  });
});
