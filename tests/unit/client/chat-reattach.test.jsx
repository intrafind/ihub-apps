import '@testing-library/jest-dom';
import { renderHook, act } from '@testing-library/react';

/**
 * Re-attaching to a turn that is still running when the chat is reopened.
 *
 * A durable chat's turn outlives the browser that started it. Reopening the
 * chat used to show the stored transcript — the question, and nothing after
 * it — and then sit there: the stream was never connected, so no frame could
 * arrive, and the partial answer already in the run ledger was never asked
 * for. The chat looked stuck until the turn ended and the page was loaded a
 * second time.
 *
 * `reattachToRun` replays the ledger through the same `handleEvent` the live
 * stream uses, then connects. Both halves are pinned here, along with the
 * `onSettled` callback the caller needs to re-read the store once the turn
 * finishes.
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
  checkAppChatStatus: jest.fn().mockResolvedValue({ active: true, processing: true })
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
const { fetchWithAuthRetry } = require('../../../client/src/shared/utils/openSseStream');
const { checkAppChatStatus, stopAppChatStream } = require('../../../client/src/api');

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
  mockOpenCalls.length = 0;
  mockEmitters.length = 0;
  ledgerPages.length = 0;
  sessionStorage.clear();
  fetchWithAuthRetry.mockClear();
  checkAppChatStatus.mockReset().mockResolvedValue({ active: true, processing: true });
  stopAppChatStream.mockClear();
});

test('replays what the ledger already holds, then follows the stream', async () => {
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'Searching' }),
      envelope(3, 'step/delta', { step: 0, kind: 'text', content: ' the web…' })
    ])
  );

  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  let attached;
  await act(async () => {
    attached = await result.current.reattachToRun(RUN_ID);
  });

  expect(attached).toBe(true);
  // The partial answer is on screen, not a blank bubble.
  const assistant = result.current.messages.filter(m => m.role === 'assistant');
  expect(assistant).toHaveLength(1);
  expect(assistant[0].content).toBe('Searching the web…');
  expect(result.current.processing).toBe(true);
  // And the surface is now following the live stream for the rest of it,
  // resumed after the last ledger event it replayed.
  expect(mockOpenCalls).toEqual([
    `/api/apps/acme/chat/chat-abc?resumeRun=${RUN_ID}&afterLedgerSeq=3`
  ]);
});

test('does not attach to a run that already ended, and settles instead', async () => {
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'done already' }),
      envelope(3, 'run/ended', { status: 'completed', finishReason: 'stop' })
    ])
  );

  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  const onSettled = jest.fn();
  let attached;
  await act(async () => {
    attached = await result.current.reattachToRun(RUN_ID, { onSettled });
  });

  expect(attached).toBe(false);
  // Opening a stream for a finished run would leave the composer behind a
  // Stop button until the connection timed out.
  expect(mockOpenCalls).toEqual([]);
  expect(onSettled).toHaveBeenCalledTimes(1);
  expect(result.current.processing).toBe(false);
});

test('a live run/ended on the attached run settles it', async () => {
  // The live half of the reattach had no test at all: the suite's stream mock
  // never delivered an event, so no terminal frame ever reached `handleEvent`
  // and both `settleReattachedRun` calls could be deleted with every test
  // still passing.
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'still going' })
    ])
  );

  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  const onSettled = jest.fn();
  await act(async () => {
    await result.current.reattachToRun(RUN_ID, { onSettled });
  });
  expect(onSettled).not.toHaveBeenCalled();

  const emit = mockEmitters[mockEmitters.length - 1];
  await act(async () => {
    emit('run/ended', envelope(3, 'run/ended', { status: 'completed', finishReason: 'stop' }));
  });

  expect(onSettled).toHaveBeenCalledTimes(1);
  expect(result.current.processing).toBe(false);
});

test('another run ending in the same chat does not settle the attached one', async () => {
  // A chat can have several runs in flight — a workflow child, a superseded
  // turn — and only the one this surface attached to means the store is worth
  // re-reading.
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'still going' })
    ])
  );

  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  const onSettled = jest.fn();
  await act(async () => {
    await result.current.reattachToRun(RUN_ID, { onSettled });
  });

  const emit = mockEmitters[mockEmitters.length - 1];
  await act(async () => {
    emit('run/ended', {
      v: 2,
      seq: 3,
      runId: 'some-other-run',
      ts: new Date(3000).toISOString(),
      type: 'run/ended',
      data: { status: 'completed', finishReason: 'stop' }
    });
  });

  expect(onSettled).not.toHaveBeenCalled();
});

test('a stream that drops settles the attached run rather than latching it forever', async () => {
  // The turn being re-attached to outlived the browser that started it, so the
  // connection dropping or timing out is its ordinary ending. A stream-level
  // error stamps the *chat* id as its runId, so nothing could ever match it
  // against the attached run: the attachment stayed latched, the caller never
  // re-read the store, and the chat kept a partial projection and a running
  // badge until a reload.
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'half an answer' })
    ])
  );

  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  const onSettled = jest.fn();
  await act(async () => {
    await result.current.reattachToRun(RUN_ID, { onSettled });
  });

  const emit = mockEmitters[mockEmitters.length - 1];
  await act(async () => {
    emit('stream/error', {
      v: 2,
      seq: 0,
      // What `syntheticStreamError` stamps: the stream id, which is the chat.
      runId: 'chat-abc',
      ts: new Date(0).toISOString(),
      type: 'stream/error',
      data: { message: 'connection lost' }
    });
  });

  expect(onSettled).toHaveBeenCalledTimes(1);
  expect(result.current.processing).toBe(false);
});

test('a replayed run/ended does not report the previous chat s prompt', async () => {
  // The replay runs through the *live* `handleEvent`, so a `run/ended` in it
  // reaches `onMessageComplete(content, lastUserMessage)` exactly as a live one
  // does. That reference used to survive a chat switch, so reopening a chat
  // whose turn had already finished fired the callback with this chat's answer
  // under the *previous* chat's question — enough, on a canvas-enabled app, to
  // navigate the user out of the chat they just opened.
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: {} }),
      envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'the answer for chat B' }),
      envelope(3, 'run/ended', { status: 'completed', finishReason: 'stop' })
    ])
  );

  const completed = [];
  const { result, rerender } = renderHook(
    ({ chatId }) =>
      useAppChat({
        appId: 'acme',
        chatId,
        onMessageComplete: (content, prompt) => completed.push({ content, prompt })
      }),
    { initialProps: { chatId: 'chat-a' } }
  );

  // A turn in chat A, then the user opens chat B without answering anything in
  // it — the ordinary "come back to a chat that finished while I was away".
  await act(async () => {
    result.current.sendMessage({
      displayMessage: 'the question I asked in chat A',
      apiMessage: { content: 'the question I asked in chat A' },
      params: { modelId: 'model-x' }
    });
  });
  await act(async () => {
    rerender({ chatId: 'chat-b' });
  });

  await act(async () => {
    await result.current.reattachToRun(RUN_ID);
  });

  for (const call of completed) {
    expect(call.prompt).not.toBe('the question I asked in chat A');
  }
});

test('a ledger that cannot be read still connects rather than giving up', async () => {
  fetchWithAuthRetry.mockImplementationOnce(async () => ({ ok: false, status: 503 }));

  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  let attached;
  await act(async () => {
    attached = await result.current.reattachToRun(RUN_ID);
  });

  // Without the replay the surface misses what already happened, but the rest
  // of the answer is still worth having — and it is what the store will hold.
  expect(attached).toBe(true);
  expect(mockOpenCalls).toEqual([
    `/api/apps/acme/chat/chat-abc?resumeRun=${RUN_ID}&afterLedgerSeq=0`
  ]);
});

test('a chat left mid-replay gets neither the rest of the replay nor the stream', async () => {
  // The ledger read is still out when the user opens another chat.
  let releaseLedger;
  fetchWithAuthRetry.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        releaseLedger = () =>
          resolve({
            ok: true,
            json: async () =>
              page([
                envelope(1, 'run/started', { kind: 'chat', refs: {} }),
                envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'Old answer' })
              ])
          });
      })
  );

  const { result, rerender } = renderHook(({ chatId }) => useAppChat({ appId: 'acme', chatId }), {
    initialProps: { chatId: 'chat-left' }
  });

  let attaching;
  act(() => {
    attaching = result.current.reattachToRun(RUN_ID);
  });
  rerender({ chatId: 'chat-opened' });

  let attached;
  await act(async () => {
    releaseLedger();
    attached = await attaching;
  });

  expect(attached).toBe(false);
  // Nothing of the old run in the chat now open, and no stream for the old one.
  expect(result.current.messages.some(m => m.content === 'Old answer')).toBe(false);
  expect(mockOpenCalls).toEqual([]);
  expect(result.current.processing).toBe(false);
});

test('reports the chat once the server has accepted the turn', async () => {
  const { sendAppChatMessage } = require('../../../client/src/api');
  let accept;
  sendAppChatMessage.mockImplementationOnce(() => new Promise(resolve => (accept = resolve)));
  const onMessageAccepted = jest.fn();
  const { result } = renderHook(() =>
    useAppChat({ appId: 'acme', chatId: 'chat-abc', onMessageAccepted })
  );

  await act(async () => {
    result.current.sendMessage({
      displayMessage: { content: 'Hello' },
      apiMessage: { content: 'Hello' },
      params: {}
    });
  });
  // The request goes out once the stream reports it is connected…
  const emit = mockEmitters[mockEmitters.length - 1];
  await act(async () => {
    emit('stream/connected', envelope(1, 'stream/connected', {}));
  });
  // …and until the server has answered it, the chat is not accepted.
  expect(sendAppChatMessage).toHaveBeenCalled();
  expect(onMessageAccepted).not.toHaveBeenCalled();

  await act(async () => accept({}));
  expect(onMessageAccepted).toHaveBeenCalledWith('chat-abc');
});

test('reattaching to nothing is a no-op', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  let attached;
  await act(async () => {
    attached = await result.current.reattachToRun(null);
  });

  expect(attached).toBe(false);
  expect(fetchWithAuthRetry).not.toHaveBeenCalled();
  expect(mockOpenCalls).toEqual([]);
});

test('re-attaching over an open stream does not stop the turn it follows (#2830)', async () => {
  // The stop endpoint aborts a stored turn — a scheduled run's included — so a
  // surface that only replaces its own connection must never send it.
  ledgerPages.push(page([envelope(1, 'run/started', { kind: 'chat', refs: {} })]));
  ledgerPages.push(page([envelope(1, 'run/started', { kind: 'chat', refs: {} })]));
  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));

  await act(async () => {
    await result.current.reattachToRun(RUN_ID);
  });
  await act(async () => {
    await result.current.reattachToRun(RUN_ID);
  });

  expect(mockOpenCalls).toHaveLength(2);
  expect(stopAppChatStream).not.toHaveBeenCalled();
});

describe('the heartbeat backstop for a turn nobody is running', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** Attach to a run whose ledger has no terminal frame. */
  async function attachToStrandedRun() {
    ledgerPages.push(
      page([
        envelope(1, 'run/started', { kind: 'chat', refs: {} }),
        envelope(2, 'step/delta', { step: 0, kind: 'text', content: 'half an answer' })
      ])
    );
    const rendered = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));
    await act(async () => {
      await rendered.result.current.reattachToRun(RUN_ID);
    });
    expect(rendered.result.current.processing).toBe(true);
    return rendered;
  }

  test('releases the composer when the server is running nothing on the chat', async () => {
    // A restart leaves the chat document `running` with a live `activeRunId`
    // and no terminal frame in the ledger, so the replay attaches and the SSE
    // connects — to a turn that ended in a process that no longer exists. No
    // frame can ever arrive, so the chat rendered as generating, with the
    // composer disabled behind a Stop button, on every single open.
    checkAppChatStatus.mockResolvedValue({ active: true, processing: false });
    const { result } = await attachToStrandedRun();

    await act(async () => {
      jest.advanceTimersByTime(60000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.processing).toBe(false);
    // Nothing is running on the server, so there is nothing to stop — and the
    // client never sends a stop of its own.
    expect(stopAppChatStream).not.toHaveBeenCalled();
  });

  test('"Clear chat" still stops a run whose stream was dropped', async () => {
    // The surface detached (the server no longer holds its stream) but the run
    // it followed may still be going: a stored turn outlives its viewers.
    checkAppChatStatus.mockResolvedValue({ active: false });
    const { result } = await attachToStrandedRun();

    await act(async () => {
      jest.advanceTimersByTime(60000);
      await Promise.resolve();
      await Promise.resolve();
    });
    // The page looks for the run again; it never stops it by itself.
    const answer = () => result.current.messages.find(m => m.role === 'assistant');
    expect(answer().connection).toEqual({ state: 'reconnecting' });
    expect(stopAppChatStream).not.toHaveBeenCalled();

    await act(async () => {
      result.current.cancelGeneration('clear-chat');
    });
    expect(stopAppChatStream).toHaveBeenCalledTimes(1);
    expect(stopAppChatStream).toHaveBeenCalledWith('acme', 'chat-abc', { source: 'clear-chat' });
    expect(result.current.processing).toBe(false);
    expect(answer().connection).toBeUndefined();

    // The stop is sent once; clearing again finds nothing to stop.
    await act(async () => {
      result.current.cancelGeneration('clear-chat');
    });
    expect(stopAppChatStream).toHaveBeenCalledTimes(1);
  });

  test('"Clear chat" sends nothing when the server was running nothing', async () => {
    checkAppChatStatus.mockResolvedValue({ active: true, processing: false });
    const { result } = await attachToStrandedRun();

    await act(async () => {
      jest.advanceTimersByTime(60000);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      result.current.cancelGeneration('clear-chat');
    });
    expect(stopAppChatStream).not.toHaveBeenCalled();
  });

  test('does not stop a turn this surface sent itself', async () => {
    // The window the predicate exists for: a stream opened for our own turn is
    // connected before the turn's POST reaches the server, so `processing` is
    // legitimately false for a moment. Acting on it there would cancel the
    // message the user just sent. Only a surface following a turn it did not
    // start can read "the server is running nothing" as the whole answer.
    checkAppChatStatus.mockResolvedValue({ active: true, processing: false });
    const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-own-turn' }));

    await act(async () => {
      result.current.sendMessage({
        displayMessage: 'a question of our own',
        apiMessage: { content: 'a question of our own' },
        params: { modelId: 'model-x' }
      });
    });
    expect(result.current.processing).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(60000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.processing).toBe(true);
  });

  test('leaves a turn that is genuinely producing alone', async () => {
    checkAppChatStatus.mockResolvedValue({ active: true, processing: true });
    const { result } = await attachToStrandedRun();

    await act(async () => {
      jest.advanceTimersByTime(60000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.processing).toBe(true);
  });
});

test('Stop takes the sub-agent cards of the answer away with it', async () => {
  const CHILD = 'subagent-a';
  const childEnvelope = (seq, type, data) => ({ ...envelope(seq, type, data), runId: CHILD });
  const interaction = {
    id: 'sa-1',
    runId: CHILD,
    step: 0,
    kind: 'question',
    origin: 'tool',
    status: 'pending',
    prompt: { message: 'Which year should I look at?', inputType: 'text', allowSkip: true },
    source: {
      surfaceChatId: 'chat-abc',
      subAgent: { runId: CHILD, parentRunId: RUN_ID, title: 'Find the open claims', depth: 1 }
    },
    createdAt: new Date(2000).toISOString()
  };
  ledgerPages.push(
    page([
      envelope(1, 'run/started', { kind: 'chat', refs: { chatId: 'chat-abc' } }),
      childEnvelope(2, 'run/started', {
        kind: 'subagent',
        parentRunId: RUN_ID,
        refs: { chatId: 'chat-abc' }
      }),
      childEnvelope(3, 'interaction/raised', { interaction }),
      childEnvelope(4, 'run/paused', { reason: 'interaction', interactionId: 'sa-1' })
    ])
  );
  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: 'chat-abc' }));
  await act(async () => {
    await result.current.reattachToRun(RUN_ID);
  });
  const answer = () => result.current.messages.find(m => m.role === 'assistant');
  expect(answer().subAgentInteractions).toHaveLength(1);

  await act(async () => {
    result.current.cancelGeneration();
  });

  expect(answer().cancelled).toBe(true);
  expect(answer().subAgentInteractions).toBeUndefined();
});
