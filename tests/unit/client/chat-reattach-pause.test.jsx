import '@testing-library/jest-dom';
import { renderHook, act } from '@testing-library/react';

/**
 * A re-attached turn that pauses for the person keeps its card.
 *
 * Once the stream of a re-attached turn connects, the page asks the chat
 * whether the turn still runs: a turn that ended between the ledger replay and
 * the stream sends nothing on it. A turn that paused for a clarification or an
 * approval is released too, without a stored answer, so the chat reads as not
 * running; settling it then would re-read the stored transcript and drop the
 * card the person has to answer. Both windows are pinned: the pause seen in the
 * replay, and the pause that arrives live while the chat read is out.
 */

jest.mock('uuid', () => ({
  __esModule: true,
  v4: () => '00000000-0000-0000-0000-000000000000'
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t: (key, def) => def || key })
}));

jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: () => {}
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`
}));

jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  sendAppChatMessage: jest.fn().mockResolvedValue({}),
  stopAppChatStream: jest.fn().mockResolvedValue({}),
  checkAppChatStatus: jest.fn().mockResolvedValue({ active: true, processing: true }),
  fetchChat: jest.fn()
}));

const mockOpenCalls = [];
const mockEmitters = [];
const ledgerPages = [];
jest.mock('../../../client/src/shared/utils/openSseStream', () => {
  const actual = jest.requireActual('../../../client/src/shared/utils/openSseStream');
  return {
    __esModule: true,
    ...actual,
    openSseStream: jest.fn((url, { signal, onOpen, onEvent }) => {
      mockOpenCalls.push(url);
      mockEmitters.push(onEvent);
      onOpen?.();
      return new Promise(resolve => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
        return undefined;
      });
    }),
    fetchWithAuthRetry: jest.fn(async () => ({
      ok: true,
      json: async () => ledgerPages.shift() || { items: [], nextCursor: null }
    }))
  };
});

const useAppChat = require('../../../client/src/features/chat/hooks/useAppChat').default;
const { fetchChat } = require('../../../client/src/api');

const RUN_ID = 'chat-run-77';

/** An SSE v2 envelope as the ledger projection returns it. */
const envelope = (seq, type, data = {}) => ({
  v: 2,
  seq,
  runId: RUN_ID,
  ts: new Date(seq * 1000).toISOString(),
  type,
  data
});

/**
 * A ledger page holding `events`, with the paging cursor the walk needs.
 *
 * The walk ends on a page that read nothing, which has no `nextCursor`.
 */
const page = events => ({
  items: events,
  nextCursor: events.length ? `c${events[events.length - 1].seq}` : null
});

beforeEach(() => {
  ledgerPages.length = 0;
  mockEmitters.length = 0;
  mockOpenCalls.length = 0;
  fetchChat.mockReset();
});

test('a turn that paused for a clarification during the replay keeps its card once the stream connects', async () => {
  const interaction = {
    id: 'q-1',
    runId: RUN_ID,
    step: 0,
    kind: 'question',
    origin: 'tool',
    prompt: { message: 'Which year?', inputType: 'text', allowSkip: true, allowOther: false },
    policy: {},
    status: 'pending',
    source: { toolCallId: 'call-1', toolId: 'ask_user', chatId: 'chat-abc', appId: 'acme' },
    createdAt: new Date().toISOString(),
    ordinal: 1
  };
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'One question:' }),
      envelope(3, 'interaction/raised', { interaction }),
      envelope(4, 'run/paused', { reason: 'interaction', interactionId: 'q-1' })
    ])
  );
  // The paused turn stored no answer and released the chat.
  const question = { id: 'u1', role: 'user', content: 'q' };
  fetchChat.mockResolvedValue({ chat: { id: 'chat-abc', status: 'active' }, messages: [question] });
  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));
  act(() => {
    result.current.loadServerMessages([question]);
  });
  await act(async () => {
    await result.current.reattachToRun(RUN_ID, {
      onSettled: () => result.current.rereadStoredChat()
    });
  });
  const card = () => result.current.messages.find(m => m.role === 'assistant' && m.clarification);
  expect(card()).toBeTruthy();
  expect(result.current.clarificationPending).toBe(true);
  const emit = mockEmitters[mockEmitters.length - 1];
  await act(async () => {
    emit('stream/connected', { v: 2, runId: 'chat-abc', type: 'stream/connected', data: {} });
  });
  await act(async () => {
    await new Promise(r => setTimeout(r, 0));
  });
  await act(async () => {
    await new Promise(r => setTimeout(r, 0));
  });
  expect(card()).toBeTruthy();
});

test('a turn that pauses while the connect read is out keeps its card', async () => {
  const interaction = {
    id: 'q-1',
    runId: RUN_ID,
    step: 0,
    kind: 'question',
    origin: 'tool',
    prompt: { message: 'Which year?', inputType: 'text', allowSkip: true, allowOther: false },
    policy: {},
    status: 'pending',
    source: { toolCallId: 'call-1', toolId: 'ask_user', chatId: 'chat-abc', appId: 'acme' },
    createdAt: new Date().toISOString(),
    ordinal: 1
  };
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'One question:' })
    ])
  );
  const question = { id: 'u1', role: 'user', content: 'q' };
  let resolveRead;
  fetchChat.mockImplementationOnce(
    () =>
      new Promise(r => {
        resolveRead = r;
      })
  );
  fetchChat.mockResolvedValue({ chat: { id: 'chat-abc', status: 'active' }, messages: [question] });
  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));
  act(() => {
    result.current.loadServerMessages([question]);
  });
  await act(async () => {
    await result.current.reattachToRun(RUN_ID, {
      onSettled: () => result.current.rereadStoredChat()
    });
  });
  const emit = mockEmitters[mockEmitters.length - 1];
  await act(async () => {
    emit('stream/connected', { v: 2, runId: 'chat-abc', type: 'stream/connected', data: {} });
  });
  await act(async () => {
    emit('interaction/raised', envelope(3, 'interaction/raised', { interaction }));
    emit('run/paused', envelope(4, 'run/paused', { reason: 'interaction', interactionId: 'q-1' }));
  });
  await act(async () => {
    resolveRead({ chat: { id: 'chat-abc', status: 'active' }, messages: [question] });
  });
  await act(async () => {
    await new Promise(r => setTimeout(r, 0));
  });
  expect(result.current.messages.find(m => m.role === 'assistant' && m.clarification)).toBeTruthy();
});
