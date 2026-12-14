// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { renderHook, act } from '@testing-library/react';

/**
 * Which route the web client sends a chat message through (#3777): the
 * messages route `POST /api/chats/{chatId}/messages` when the server
 * advertises it (`platformConfig.chats.messagesRoute`), the app chat POST
 * otherwise, and always for a surface that asks to stay on it (the Office
 * add-in and the browser extension, `messagesRoute: false`). The route is
 * chosen in one place (`chatTurnRequest`), for the JSON POST and the POST
 * that streams its turn alike.
 *
 * Runs the real `useAppChat` and `useEventSource`; the transport
 * (`openSseStream`) is a script the test plays.
 */

jest.mock('uuid', () => ({ __esModule: true, v4: () => '00000000-0000-0000-0000-000000000000' }));
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t: (key, def) => (typeof def === 'string' ? def : key) })
}));
jest.mock('../../../client/src/utils/debugLog', () => ({ __esModule: true, debugLog: () => {} }));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`
}));
jest.mock('../../../client/src/utils/sessionManager', () => ({
  __esModule: true,
  getSessionId: () => 'session-1'
}));
jest.mock('../../../client/src/shared/hooks/useMyUsage', () => ({
  __esModule: true,
  refreshMyUsage: () => {}
}));

const mockApi = {
  sendAppChatMessage: jest.fn().mockResolvedValue({}),
  checkAppChatStatus: jest.fn().mockResolvedValue({ active: true, processing: true }),
  stopAppChatStream: jest.fn().mockResolvedValue({}),
  fetchChat: jest.fn().mockResolvedValue(null)
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  sendAppChatMessage: (...args) => mockApi.sendAppChatMessage(...args),
  checkAppChatStatus: (...args) => mockApi.checkAppChatStatus(...args),
  stopAppChatStream: (...args) => mockApi.stopAppChatStream(...args),
  fetchChat: (...args) => mockApi.fetchChat(...args)
}));

let mockPostStream = true;
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({
    isEnabled: (id, fallback) => (id === 'chatPostStream' ? mockPostStream : fallback)
  })
}));

let mockPlatformConfig = null;
jest.mock('../../../client/src/shared/contexts/platformConfigContextValue', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: mockPlatformConfig })
}));

jest.mock('../../../client/src/shared/hooks/useAiAcknowledgement', () => ({
  __esModule: true,
  useAiAcknowledgement: () => null
}));

const mockStreams = [];
jest.mock('../../../client/src/shared/utils/openSseStream', () => {
  const actual = jest.requireActual('../../../client/src/shared/utils/openSseStream');
  return {
    __esModule: true,
    ...actual,
    fetchWithAuthRetry: jest.fn(async () => ({
      ok: true,
      json: async () => ({ items: [], nextCursor: null })
    })),
    openSseStream: jest.fn(
      (url, opts) =>
        new Promise((resolve, reject) => {
          mockStreams.push({ url, opts, resolve, reject });
        })
    )
  };
});

const useAppChat = require('../../../client/src/features/chat/hooks/useAppChat').default;
const { chatTurnRequest } = require('../../../client/src/api/chatTurnRequest');

const CHAT_ID = 'chat-1';

const connected = {
  v: 2,
  seq: 1,
  runId: CHAT_ID,
  ts: '2026-11-30T10:00:00.000Z',
  type: 'stream/connected',
  data: { runId: CHAT_ID, lastSeq: 0, protocol: 2 }
};

function render(options = {}) {
  return renderHook(() => useAppChat({ appId: 'acme', chatId: CHAT_ID, ...options }));
}

function send(result, content = 'hi') {
  act(() => {
    result.current.sendMessage({
      displayMessage: content,
      apiMessage: { content },
      params: { modelId: 'model-x' }
    });
  });
}

const advertise = on => {
  mockPlatformConfig = { chats: { persistence: true, messagesRoute: on } };
};

beforeEach(() => {
  mockStreams.length = 0;
  mockPostStream = true;
  mockPlatformConfig = null;
  sessionStorage.clear();
  localStorage.clear();
  Object.values(mockApi).forEach(fn => fn.mockClear());
});

describe('chatTurnRequest: the one place the route is chosen', () => {
  const messages = [{ role: 'user', content: 'hi', messageId: 'm1' }];

  test('the messages route: the one message, the app in the body, a supersede', () => {
    expect(
      chatTurnRequest({
        appId: 'acme',
        chatId: CHAT_ID,
        messages,
        params: { modelId: 'model-x' },
        messagesRoute: true
      })
    ).toEqual({
      path: 'chats/chat-1/messages',
      body: { modelId: 'model-x', appId: 'acme', message: messages[0], onBusy: 'supersede' }
    });
  });

  test('the app chat POST: the messages list, as before', () => {
    expect(
      chatTurnRequest({ appId: 'acme', chatId: CHAT_ID, messages, params: { modelId: 'model-x' } })
    ).toEqual({ path: 'apps/acme/chat/chat-1', body: { messages, modelId: 'model-x' } });
  });
});

describe('the server advertises the messages route', () => {
  beforeEach(() => advertise(true));

  test('the POST that streams its turn goes to the messages route', async () => {
    const { result } = render();
    send(result);
    expect(mockStreams).toHaveLength(1);
    const stream = mockStreams[0];
    expect(stream.url).toBe('/api/chats/chat-1/messages');
    expect(stream.opts.method).toBe('POST');
    expect(stream.opts.body).toMatchObject({
      appId: 'acme',
      message: expect.objectContaining({ role: 'user', content: 'hi' }),
      modelId: 'model-x',
      onBusy: 'supersede'
    });
    expect(stream.opts.body.messages).toBeUndefined();
  });

  test('a 202 instead of a stream (the turn waits for a place) follows the chat stream', async () => {
    const { result } = render();
    send(result);
    await act(async () => {
      mockStreams[0].resolve({ runId: 'chat-run-9' });
      await Promise.resolve();
    });
    expect(mockStreams).toHaveLength(2);
    // The chat's stream is the app chat GET, whatever route the message took.
    expect(mockStreams[1].url).toBe('/api/apps/acme/chat/chat-1');
    expect(mockStreams[1].opts.method).toBeUndefined();
    await act(async () => mockStreams[1].opts.onEvent(connected.type, connected));
    expect(mockApi.sendAppChatMessage).not.toHaveBeenCalled();
  });

  test('without the stream flag: GET first, then the JSON POST on the messages route', async () => {
    mockPostStream = false;
    const { result } = render();
    send(result);
    expect(mockStreams[0].url).toBe('/api/apps/acme/chat/chat-1');
    await act(async () => mockStreams[0].opts.onEvent(connected.type, connected));
    expect(mockApi.sendAppChatMessage).toHaveBeenCalledTimes(1);
    expect(mockApi.sendAppChatMessage.mock.calls[0][4]).toEqual({ messagesRoute: true });
  });

  test('a surface that stays on the app chat POST (Office add-in, extension) does', async () => {
    const { result } = render({ messagesRoute: false });
    send(result);
    expect(mockStreams[0].url).toBe('/api/apps/acme/chat/chat-1');
    expect(mockStreams[0].opts.method).toBe('POST');
    expect(mockStreams[0].opts.body.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'hi' })
    ]);
    mockStreams.length = 0;

    mockPostStream = false;
    const json = render({ messagesRoute: false });
    send(json.result);
    await act(async () => mockStreams[0].opts.onEvent(connected.type, connected));
    expect(mockApi.sendAppChatMessage.mock.calls.at(-1)[4]).toEqual({ messagesRoute: false });
  });
});

describe('a server that does not advertise it', () => {
  test.each([
    ['an older server (no field)', null],
    ['the kill switch (false)', false]
  ])('%s: the app chat POST', async (_label, on) => {
    if (on !== null) advertise(on);
    const { result } = render();
    send(result);
    expect(mockStreams[0].url).toBe('/api/apps/acme/chat/chat-1');
    expect(mockStreams[0].opts.body.onBusy).toBeUndefined();
  });
});
