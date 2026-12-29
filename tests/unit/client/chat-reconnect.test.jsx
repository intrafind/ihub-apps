// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { ReadableStream } from 'node:stream/web';
import { TextEncoder, TextDecoder } from 'node:util';
import { renderHook, render, screen, fireEvent, act } from '@testing-library/react';

/**
 * The connection of an answer breaks before the answer ended (the server
 * restarts, a proxy drops it), in both ways a turn is streamed: the chat's GET
 * stream (`chatPostStream` off) and the turn's own POST (on).
 *
 * Runs the real `useAppChat`, `useEventSource`, `openSseStream` and SSE parser
 * against a stand-in for `fetch`, so a broken read is what the browser makes of
 * it. The page keeps what it drew, never writes an error into the answer, and
 * does what the chat says once the server answers again.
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
  sendAppChatMessage: jest.fn(),
  checkAppChatStatus: jest.fn(),
  stopAppChatStream: jest.fn(),
  fetchChat: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  sendAppChatMessage: (...args) => mockApi.sendAppChatMessage(...args),
  checkAppChatStatus: (...args) => mockApi.checkAppChatStatus(...args),
  stopAppChatStream: (...args) => mockApi.stopAppChatStream(...args),
  fetchChat: (...args) => mockApi.fetchChat(...args)
}));

let mockPostStream = false;
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({
    isEnabled: (id, fallback) => (id === 'chatPostStream' ? mockPostStream : fallback)
  })
}));

const useAppChat = require('../../../client/src/features/chat/hooks/useAppChat').default;
const { enhanceApiError } = require('../../../client/src/api/utils/apiErrors');
const { isReloadHeld } = require('../../../client/src/shared/utils/reloadGuard');
const { RECOVERY_LIMIT_MS } = require('../../../client/src/features/chat/connectionRecovery');
const ConnectionNotice =
  require('../../../client/src/features/chat/components/ConnectionNotice').default;

const CHAT_ID = 'chat-1';
const RUN_ID = 'chat-run-1';
/** Texts that must never be part of an answer. */
const ERROR_TEXT = /error|interrupted|malformed|failed/i;

let seq = 0;
/** The connections the page opened: `{ url, method, body, push(...frames), breakOff(), close() }`. */
let connections = [];
/** Whether the server is there; `'refused'` or a proxy's status when it is not. */
let server = 'up';
let ledger = [];

const envelope = (type, data = {}, runId = RUN_ID, extra = {}) => ({
  v: 2,
  seq: ++seq,
  runId,
  ts: new Date(1773561600000 + seq * 1000).toISOString(),
  type,
  data,
  ...extra
});
const connected = () => envelope('stream/connected', { runId: CHAT_ID, lastSeq: 0 }, CHAT_ID);
const delta = content => envelope('step/delta', { step: 0, kind: 'text', content });
const ended = () => envelope('run/ended', { status: 'completed', finishReason: 'stop' });

function connection(url, init) {
  let controller;
  const body = new ReadableStream({ start: c => (controller = c) });
  init.signal?.addEventListener('abort', () => {
    try {
      controller.error(new DOMException('aborted', 'AbortError'));
    } catch {
      // already closed
    }
  });
  const entry = {
    url,
    method: init.method,
    body: init.body ? JSON.parse(init.body) : undefined,
    signal: init.signal,
    push: (...frames) =>
      act(async () => {
        for (const frame of frames) {
          const text = `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`;
          controller.enqueue(new TextEncoder().encode(text));
        }
        await jest.advanceTimersByTimeAsync(0);
      }),
    // What Chromium rejects the read with when the server is gone.
    breakOff: () =>
      act(async () => {
        controller.error(new TypeError('network error'));
        await jest.advanceTimersByTimeAsync(0);
      }),
    close: () =>
      act(async () => {
        controller.close();
        await jest.advanceTimersByTimeAsync(0);
      })
  };
  connections.push(entry);
  return { ok: true, status: 200, headers: new Map(), body };
}

const networkError = () => enhanceApiError({ code: 'ERR_NETWORK', message: 'Network Error' });
const refusal = status =>
  enhanceApiError({ message: `status ${status}`, response: { status, data: {} } });
/** `answer()` while the server is up; what the browser gets while it is not. */
async function reach(answer) {
  if (server === 'refused') throw networkError();
  if (server !== 'up') throw refusal(server);
  return answer();
}

const advance = ms => act(async () => jest.advanceTimersByTimeAsync(ms));
const answerOf = result => result.current.messages.filter(m => m.role === 'assistant').at(-1);
const stored = (chat, ...messages) => ({ chat: { id: CHAT_ID, ...chat }, messages });
const running = messageId =>
  stored(
    { status: 'running', activeRunId: RUN_ID },
    { id: 'u1', role: 'user', content: 'hi', clientMessageId: messageId, runId: RUN_ID }
  );
const finished = messageId =>
  stored(
    { status: 'active', activeRunId: null },
    { id: 'u1', role: 'user', content: 'hi', clientMessageId: messageId, runId: RUN_ID },
    { id: 'a1', role: 'assistant', content: 'The stored answer', runId: RUN_ID }
  );

function chat() {
  const rendered = renderHook(() => useAppChat({ appId: 'acme', chatId: CHAT_ID }));
  return rendered.result;
}
async function send(result) {
  await act(async () => {
    result.current.sendMessage({
      displayMessage: 'hi',
      apiMessage: { content: 'hi' },
      params: { modelId: 'm' }
    });
    await jest.advanceTimersByTimeAsync(0);
  });
  return answerOf(result).id;
}
/** Send a message and draw the first words of its answer. */
async function writing(result) {
  const messageId = await send(result);
  const started = envelope('run/started', { kind: 'chat', refs: { chatId: CHAT_ID, messageId } });
  ledger = [{ ...started, seq: 1 }];
  await connections[0].push(connected(), started, delta('First words'));
  expect(answerOf(result).content).toBe('First words');
  return messageId;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  global.TextDecoder = TextDecoder;
  seq = 0;
  connections = [];
  server = 'up';
  ledger = [];
  mockPostStream = false;
  Object.values(mockApi).forEach(fn => fn.mockReset());
  mockApi.sendAppChatMessage.mockImplementation(() => reach(() => ({ runId: RUN_ID })));
  mockApi.checkAppChatStatus.mockImplementation(() =>
    reach(() => ({ active: true, processing: true }))
  );
  mockApi.stopAppChatStream.mockResolvedValue({});
  global.fetch = jest.fn(async (url, init = {}) => {
    if (server === 'refused') throw new TypeError('Failed to fetch');
    if (server !== 'up') {
      return { ok: false, status: server, json: async () => JSON.parse('<html>') };
    }
    if (url.includes('/events?')) {
      return { ok: true, status: 200, json: async () => ({ items: ledger, nextCursor: null }) };
    }
    return connection(url, init);
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  delete global.fetch;
});

describe.each([
  ['the chat GET stream', false],
  ['the POST that streams the turn', true]
])('%s breaks in the middle of an answer', (_name, postStream) => {
  beforeEach(() => {
    mockPostStream = postStream;
  });

  test('keeps the text, waits for the server and goes on with the answer', async () => {
    const result = chat();
    const messageId = await writing(result);
    mockApi.fetchChat.mockImplementation(() => reach(() => running(messageId)));

    server = 'refused';
    await connections[0].breakOff();
    expect(answerOf(result).content).toBe('First words');
    expect(answerOf(result).connection).toEqual({ state: 'reconnecting' });
    expect(answerOf(result).loading).toBe(true);
    expect(result.current.processing).toBe(true);
    // The server is back for the proxy, not for requests yet.
    await advance(5000);
    server = 503;
    await advance(10000);
    expect(answerOf(result).content).toBe('First words');
    expect(connections).toHaveLength(1);

    server = 'up';
    await advance(12000);
    expect(connections).toHaveLength(2);
    expect(connections[1].method).toBe('GET');
    expect(connections[1].url).toBe(
      `/api/apps/acme/chat/${CHAT_ID}?resumeRun=${RUN_ID}&afterLedgerSeq=1`
    );
    await connections[1].push(connected());
    expect(answerOf(result).connection).toBeUndefined();
    await connections[1].push(
      envelope('run/resumed', { reason: 'restart', attempt: 2 }),
      delta('First words, and the rest.')
    );
    expect(answerOf(result).content).toBe('First words, and the rest.');
    expect(answerOf(result).resumedAfterRestart).toMatchObject({ attempt: 2 });
    mockApi.fetchChat.mockResolvedValue(finished(messageId));
    await connections[1].push(ended());
    await advance(0);

    expect(answerOf(result).content).toBe('The stored answer');
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.processing).toBe(false);
    // One message, one turn.
    const posts = connections.filter(c => c.method === 'POST').length;
    expect(posts + mockApi.sendAppChatMessage.mock.calls.length).toBe(1);
    expect(mockApi.stopAppChatStream).not.toHaveBeenCalled();
  });

  test('a stream the server ends early counts as broken too', async () => {
    const result = chat();
    const messageId = await writing(result);
    mockApi.fetchChat.mockResolvedValue(running(messageId));
    await connections[0].close();
    await advance(0);
    expect(connections).toHaveLength(2);
    expect(connections[1].url).toContain(`resumeRun=${RUN_ID}`);
  });

  test('an answer that ended meanwhile is taken from the store', async () => {
    const result = chat();
    const messageId = await writing(result);
    server = 502;
    mockApi.fetchChat.mockImplementation(() => reach(() => finished(messageId)));
    await connections[0].breakOff();
    await advance(1000);
    server = 'up';
    await advance(10000);
    expect(answerOf(result).content).toBe('The stored answer');
    expect(answerOf(result).connection).toBeUndefined();
    expect(result.current.processing).toBe(false);
    expect(connections).toHaveLength(1);
  });

  test('an answer the restarted server gives up on is shown as it was stored', async () => {
    const result = chat();
    const messageId = await writing(result);
    mockApi.fetchChat.mockResolvedValue(running(messageId));
    // The server runs nothing for the chat until it settles it.
    mockApi.checkAppChatStatus.mockResolvedValue({ active: true, processing: false });
    await connections[0].breakOff();
    await connections[1].push(connected());
    await advance(100000);
    expect(answerOf(result).content).toBe('First words');
    expect(result.current.processing).toBe(true);
    const interrupted = finished(messageId);
    interrupted.messages[1] = {
      ...interrupted.messages[1],
      content: '',
      error: { code: 'RUN_INTERRUPTED', message: 'The server stopped.' }
    };
    mockApi.fetchChat.mockResolvedValue(interrupted);
    await advance(16000);
    expect(answerOf(result)).toMatchObject({ error: true, errorCode: 'RUN_INTERRUPTED' });
    expect(result.current.processing).toBe(false);
  });

  test('after two minutes it says so, and "Try again" reconnects', async () => {
    const result = chat();
    const messageId = await writing(result);
    server = 'refused';
    mockApi.fetchChat.mockImplementation(() => reach(() => finished(messageId)));
    await connections[0].breakOff();
    await advance(RECOVERY_LIMIT_MS - 1);
    expect(answerOf(result).connection.state).toBe('reconnecting');
    // Backs off: a server that is down is not asked in a tight loop.
    expect(mockApi.fetchChat.mock.calls.length).toBeLessThan(18);
    await advance(1);
    expect(answerOf(result)).toMatchObject({
      content: 'First words',
      loading: false,
      connection: { state: 'failed' }
    });
    expect(result.current.processing).toBe(false);
    const asked = mockApi.fetchChat.mock.calls.length;
    await advance(60000);
    expect(mockApi.fetchChat).toHaveBeenCalledTimes(asked);

    server = 'up';
    await act(async () => {
      answerOf(result).connection.onAction();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(answerOf(result).content).toBe('The stored answer');
  });

  test('Stop ends the reconnecting', async () => {
    const result = chat();
    await writing(result);
    server = 'refused';
    mockApi.fetchChat.mockImplementation(() => reach(() => null));
    await connections[0].breakOff();
    await act(async () => {
      result.current.cancelGeneration();
    });
    expect(answerOf(result).connection).toBeUndefined();
    expect(answerOf(result).content).toMatch(/^First words/);
    expect(result.current.processing).toBe(false);
    const asked = mockApi.fetchChat.mock.calls.length;
    await advance(RECOVERY_LIMIT_MS * 2);
    expect(mockApi.fetchChat).toHaveBeenCalledTimes(asked);
  });

  test('a message the server never got is kept, and sent again once when asked', async () => {
    server = 'refused';
    // The chat is new: the server does not know it.
    mockApi.fetchChat.mockImplementation(() =>
      reach(() => {
        throw refusal(404);
      })
    );
    const result = chat();
    const messageId = await send(result);
    expect(answerOf(result).connection).toEqual({ state: 'reconnecting' });
    server = 'up';
    await advance(15000);
    expect(answerOf(result)).toMatchObject({
      content: '',
      loading: false,
      connection: { state: 'notStored' }
    });
    expect(result.current.messages[0]).toMatchObject({ role: 'user', content: 'hi', unsent: true });
    // Reading the transcript again does not take it off the screen.
    act(() => {
      result.current.loadServerMessages([{ id: 'old', role: 'user', content: 'before' }]);
    });
    expect(result.current.messages.map(m => m.content)).toEqual(['before', 'hi', '']);
    // A page that reloads itself now would take the message away.
    expect(isReloadHeld()).toBe(true);
    const sent = () =>
      connections.filter(c => c.method === 'POST').length +
      mockApi.sendAppChatMessage.mock.calls.length;
    expect(sent()).toBe(0);

    await act(async () => {
      answerOf(result).connection.onAction();
      await jest.advanceTimersByTimeAsync(0);
    });
    await advance(5000);
    await connections
      .at(-1)
      .push(
        connected(),
        envelope('run/started', { kind: 'chat', refs: { chatId: CHAT_ID, messageId } }),
        delta('Hello'),
        ended()
      );
    expect(sent()).toBe(1);
    expect(answerOf(result)).toMatchObject({ content: 'Hello', loading: false });
    expect(answerOf(result).connection).toBeUndefined();
    expect(result.current.messages).toHaveLength(3);
    expect(isReloadHeld()).toBe(false);
  });

  test('"Send again" sends nothing when the server has the message after all', async () => {
    server = 'refused';
    mockApi.fetchChat.mockImplementation(() =>
      reach(() => {
        throw refusal(404);
      })
    );
    const result = chat();
    const messageId = await send(result);
    server = 'up';
    await advance(15000);
    expect(answerOf(result).connection.state).toBe('notStored');
    mockApi.fetchChat.mockResolvedValue(finished(messageId));
    const opened = connections.length;
    await act(async () => {
      answerOf(result).connection.onAction();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(answerOf(result).content).toBe('The stored answer');
    expect(result.current.messages).toHaveLength(2);
    expect(connections).toHaveLength(opened);
    expect(mockApi.sendAppChatMessage).not.toHaveBeenCalled();
  });

  test('no error text ever reaches the answer', async () => {
    const result = chat();
    await writing(result);
    server = 'refused';
    mockApi.fetchChat.mockImplementation(() => reach(() => null));
    await connections[0].breakOff();
    await advance(RECOVERY_LIMIT_MS + 1000);
    expect(answerOf(result).content).not.toMatch(ERROR_TEXT);
  });
});

test('a POST in flight when the stream breaks is not sent again on the new stream', async () => {
  // The app chat POST is answered when the turn ends, so it is open all along.
  let failPost;
  mockApi.sendAppChatMessage.mockImplementation(
    () => new Promise((_resolve, reject) => (failPost = reject))
  );
  const result = chat();
  const messageId = await writing(result);
  mockApi.fetchChat.mockResolvedValue(running(messageId));
  await connections[0].breakOff();
  await act(async () => failPost(networkError()));
  await advance(1000);
  await connections[1].push(connected());
  await advance(1000);
  expect(mockApi.sendAppChatMessage).toHaveBeenCalledTimes(1);
  expect(answerOf(result).connection).toBeUndefined();
});

test('a connection that opens and drops at once backs off instead of looping', async () => {
  const result = chat();
  const messageId = await writing(result);
  mockApi.fetchChat.mockResolvedValue(running(messageId));
  await connections[0].breakOff();
  for (let drop = 1; drop <= 3; drop++) {
    await connections[drop].push(connected());
    await connections[drop].breakOff();
    await advance(500);
    expect(connections).toHaveLength(drop + 1);
    await advance(10000);
    expect(connections).toHaveLength(drop + 2);
  }
});

test('a refusal of the stream is told as before, not retried', async () => {
  global.fetch = jest.fn(async () => ({
    ok: false,
    status: 404,
    json: async () => ({ detail: 'Chat session not found' })
  }));
  const result = chat();
  await send(result);
  expect(answerOf(result).content).toContain('Chat session not found');
  expect(answerOf(result).connection).toBeUndefined();
  expect(result.current.processing).toBe(false);
});

test('the line under the answer names the state and offers its action', () => {
  const onAction = jest.fn();
  const { rerender } = render(<ConnectionNotice connection={{ state: 'reconnecting' }} />);
  expect(screen.getByText('Connection lost. Reconnecting…')).toBeInTheDocument();
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<ConnectionNotice connection={{ state: 'failed', onAction }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(onAction).toHaveBeenCalledTimes(1);
  rerender(<ConnectionNotice connection={{ state: 'notStored', onAction }} disabled />);
  expect(screen.getByRole('button', { name: 'Send again' })).toBeDisabled();
});
