// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { renderHook, act } from '@testing-library/react';

/**
 * Messages the person sends into the running answer of a chat (#3191), as the
 * chat hook handles them with the real stream transport (the chat's GET
 * stream; only the network is stubbed):
 *
 * - a message sent shows at once and takes the id the server answers with;
 * - `steer/applied` with `step` takes it off the list and draws it in the
 *   answer (`appliedMessages`), with the activity item the server named;
 * - the stream stays open past the answer's `run/ended` while a message sent
 *   into it waits for its frame, and closes once none waits;
 * - `steer/applied` with `nextRunId` places the next turn's question and answer
 *   at once; the chat's stream follows that turn itself (no second stream), and
 *   it is re-attached to only when its start does not come before the hold ends;
 * - a held stream lets go after `TURN_END_HOLD_MS` or on a stream error;
 * - the run a message goes to is never the one of an earlier, broken or paused turn;
 * - after Stop answer, a message that waited comes back as a notice;
 * - `steer/dropped` gives the text back; a frame of a run the page does not
 *   show changes no message.
 */

jest.mock('uuid', () => ({
  __esModule: true,
  v4: () => '00000000-0000-0000-0000-000000000000'
}));
jest.mock('react-i18next', () =>
  require('./helpers/i18nMock').resolvingRefs({
    __esModule: true,
    useTranslation: () => ({ t: (key, def) => (typeof def === 'string' ? def : key) })
  })
);
jest.mock('../../../client/src/utils/debugLog', () => ({ __esModule: true, debugLog: () => {} }));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`
}));
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  sendAppChatMessage: jest.fn().mockResolvedValue({}),
  stopAppChatStream: jest.fn().mockResolvedValue({}),
  checkAppChatStatus: jest.fn().mockResolvedValue({ active: true, processing: true }),
  sendHumanEvent: jest.fn(),
  removeHumanEvent: jest.fn(),
  fetchChat: jest.fn()
}));

const mockOpenCalls = [];
const mockEmitters = [];
const mockSignals = [];
jest.mock('../../../client/src/shared/utils/openSseStream', () => {
  const actual = jest.requireActual('../../../client/src/shared/utils/openSseStream');
  return {
    __esModule: true,
    ...actual,
    openSseStream: jest.fn((url, { signal, onOpen, onEvent }) => {
      mockOpenCalls.push(url);
      // A browser delivers nothing on a stream once it is aborted.
      mockEmitters.push((...args) => {
        if (!signal.aborted) onEvent(...args);
      });
      mockSignals.push(signal);
      onOpen?.();
      return new Promise(resolve => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
        return undefined;
      });
    }),
    // The next turn has no ledger yet.
    fetchWithAuthRetry: jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
  };
});

const useAppChat = require('../../../client/src/features/chat/hooks/useAppChat').default;
const { TURN_END_HOLD_MS } = require('../../../client/src/shared/hooks/useEventSource');
const { sendHumanEvent, fetchChat } = require('../../../client/src/api');

const RUN = 'chat-run-1';
let seq = 0;
const frame = (runId, type, data = {}) => ({
  v: 2,
  seq: ++seq,
  runId,
  ts: new Date(seq * 1000).toISOString(),
  type,
  data
});

/** Send a message and bring its turn's stream to a running run. */
async function startTurn(result) {
  act(() => {
    result.current.sendMessage({
      displayMessage: { content: 'Write the report' },
      apiMessage: { content: 'Write the report' },
      params: {}
    });
  });
  const emit = mockEmitters.at(-1);
  await act(async () => {
    emit('stream/connected', frame('chat-1', 'stream/connected', {}));
  });
  const exchangeId = result.current.messages.at(-1).id;
  await act(async () => {
    emit(
      'run/started',
      frame(RUN, 'run/started', { kind: 'chat', refs: { messageId: exchangeId } })
    );
  });
  return { emit, exchangeId };
}

beforeEach(() => {
  seq = 0;
  mockOpenCalls.length = 0;
  mockEmitters.length = 0;
  mockSignals.length = 0;
  sendHumanEvent.mockReset();
  fetchChat.mockReset().mockResolvedValue({ chat: { status: 'active' }, messages: [] });
});

test('a message read at a step leaves the list and is drawn in the answer', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
  const { emit, exchangeId } = await startTurn(result);
  expect(result.current.runningRunId).toBe(RUN);

  sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'steer-1', effect: 'steer_queued' });
  await act(async () => {
    await result.current.steering.send(RUN, 'Use the 2025 numbers');
  });
  expect(sendHumanEvent).toHaveBeenCalledWith(RUN, {
    kind: 'steer',
    message: 'Use the 2025 numbers'
  });
  expect(result.current.steering.items).toEqual([
    expect.objectContaining({ id: 'steer-1', runId: RUN, kind: 'steer', actions: ['remove'] })
  ]);

  await act(async () => {
    emit(
      'steer/applied',
      frame(RUN, 'steer/applied', {
        id: 'steer-1',
        kind: 'steer',
        text: 'Use the 2025 numbers',
        step: 1,
        activityKind: 'user_message'
      })
    );
  });
  expect(result.current.steering.items).toEqual([]);
  const answer = result.current.messages.find(m => m.id === exchangeId);
  expect(answer.appliedMessages).toEqual([
    { id: 'steer-1', text: 'Use the 2025 numbers', step: 1, activityKind: 'user_message' }
  ]);
});

test('the stream stays open past the end of the answer while a message waits for its frame', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
  const { emit } = await startTurn(result);
  sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'steer-2', effect: 'steer_queued' });
  await act(async () => {
    await result.current.steering.send(RUN, 'And skip the appendix');
  });

  await act(async () => {
    emit('run/ended', frame(RUN, 'run/ended', { status: 'aborted', finishReason: 'cancelled' }));
  });
  const signal = mockSignals.at(-1);
  expect(signal.aborted).toBe(false);
  expect(result.current.runningRunId).toBeNull();

  await act(async () => {
    emit(
      'steer/dropped',
      frame(RUN, 'steer/dropped', {
        id: 'steer-2',
        kind: 'steer',
        text: 'And skip the appendix',
        reason: 'run_stopped'
      })
    );
  });
  expect(signal.aborted).toBe(true);
  expect(result.current.steering.items).toEqual([]);
  expect(result.current.steering.dropped).toEqual([
    { id: 'steer-2', text: 'And skip the appendix', reason: 'run_stopped' }
  ]);
});

test('without a message waiting, the stream closes at the end of the answer as before', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
  const { emit } = await startTurn(result);
  await act(async () => {
    emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
  });
  expect(mockSignals.at(-1).aborted).toBe(true);
});

/** Send a message "afterwards" and end the answer with it left over as the next turn. */
async function leaveNextTurn(result, emit) {
  sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'later-1', effect: 'steer_queued' });
  await act(async () => {
    await result.current.steering.send(RUN, 'Then a summary', 'afterwards');
  });
  await act(async () => {
    emit('step/delta', frame(RUN, 'step/delta', { step: 0, kind: 'text', content: 'The report.' }));
    emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
    emit(
      'steer/applied',
      frame(RUN, 'steer/applied', {
        id: 'later-1',
        kind: 'send_after',
        text: 'Then a summary',
        nextRunId: 'chat-run-2'
      })
    );
  });
}

test('a message sent as the next turn gets its question and answer at once, and the chat stream follows its turn', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit, exchangeId } = await startTurn(result);
    sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'later-1', effect: 'steer_queued' });
    await act(async () => {
      await result.current.steering.send(RUN, 'Then a summary', 'afterwards');
    });
    expect(sendHumanEvent).toHaveBeenCalledWith(RUN, {
      kind: 'steer',
      message: 'Then a summary',
      mode: 'afterwards'
    });
    expect(result.current.steering.items[0]).toMatchObject({ id: 'later-1', kind: 'send_after' });

    await act(async () => {
      emit(
        'step/delta',
        frame(RUN, 'step/delta', { step: 0, kind: 'text', content: 'The report.' })
      );
      emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
      emit(
        'steer/applied',
        frame(RUN, 'steer/applied', {
          id: 'later-1',
          kind: 'send_after',
          text: 'Then a summary',
          nextRunId: 'chat-run-2'
        })
      );
      // Queued again on the next turn's run: no message of this page belongs to it yet.
      emit(
        'steer/queued',
        frame('chat-run-9', 'steer/queued', { id: 'x', kind: 'steer', text: 'other' })
      );
    });
    const answer = result.current.messages.find(m => m.id === exchangeId);
    expect(answer.content).toBe('The report.');
    const [question, next] = result.current.messages.slice(-2);
    expect(question).toMatchObject({ role: 'user', content: 'Then a summary' });
    expect(next).toMatchObject({ id: 'later-1', role: 'assistant', loading: true });
    expect(result.current.steering.items.map(item => item.id)).toEqual(['x']);

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await act(async () => {
      await Promise.resolve();
    });
    // The chat's GET stream carries the next turn: no second stream is opened.
    const opened = mockOpenCalls.length;
    expect(mockOpenCalls.some(url => url.includes('resumeRun='))).toBe(false);
    expect(mockSignals.at(-1).aborted).toBe(false);
    expect(result.current.processing).toBe(true);

    // The next turn's frames arrive on the same stream, into its own answer, once.
    await act(async () => {
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
      emit(
        'step/delta',
        frame('chat-run-2', 'step/delta', { step: 0, kind: 'text', content: 'Summary.' })
      );
    });
    expect(result.current.runningRunId).toBe('chat-run-2');
    expect(result.current.messages.find(m => m.id === 'later-1').content).toBe('Summary.');
    expect(result.current.messages.find(m => m.id === exchangeId).content).toBe('The report.');

    // Past the time the switch may take, nothing is re-attached to either.
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockOpenCalls).toHaveLength(opened);
    expect(result.current.messages.find(m => m.id === 'later-1').content).toBe('Summary.');

    // Its end closes the stream, and the transcript is read.
    fetchChat.mockClear();
    await act(async () => {
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockSignals.at(-1).aborted).toBe(true);
    expect(result.current.processing).toBe(false);
    expect(fetchChat).toHaveBeenCalledWith('chat-1');
  } finally {
    jest.useRealTimers();
  }
});

test('a next turn whose start never comes on the chat stream is re-attached to once the hold ends', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    const held = mockSignals.at(-1);
    expect(held.aborted).toBe(false);

    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS);
    });
    // The hold ended without the next turn: the stream let go.
    expect(held.aborted).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(mockOpenCalls.at(-1)).toContain('resumeRun=chat-run-2');
  } finally {
    jest.useRealTimers();
  }
});

test('two left-over messages with the same text are both in the next question', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    // Both wait when the answer ends: the stream stays open for their frames.
    sendHumanEvent
      .mockResolvedValueOnce({ runId: RUN, seq: 4, id: 'twice-1', effect: 'steer_queued' })
      .mockResolvedValueOnce({ runId: RUN, seq: 5, id: 'twice-2', effect: 'steer_queued' });
    await act(async () => {
      await result.current.steering.send(RUN, 'Also include Q4');
      await result.current.steering.send(RUN, 'Also include Q4');
    });
    await act(async () => {
      emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
    });
    expect(mockSignals.at(-1).aborted).toBe(false);
    await act(async () => {
      for (const id of ['twice-1', 'twice-2']) {
        emit(
          'steer/applied',
          frame(RUN, 'steer/applied', {
            id,
            kind: 'steer',
            text: 'Also include Q4',
            nextRunId: 'chat-run-2'
          })
        );
      }
      // A frame told twice (two server processes) is one message.
      emit(
        'steer/applied',
        frame(RUN, 'steer/applied', {
          id: 'twice-2',
          kind: 'steer',
          text: 'Also include Q4',
          nextRunId: 'chat-run-2'
        })
      );
    });
    const question = result.current.messages.filter(m => m.role === 'user').at(-1);
    expect(question.content).toBe('Also include Q4\n\nAlso include Q4');
  } finally {
    jest.useRealTimers();
  }
});

test('a held stream whose frame never comes lets go after the hold', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'steer-h', effect: 'steer_queued' });
    await act(async () => {
      await result.current.steering.send(RUN, 'Shorter please');
    });
    await act(async () => {
      emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
    });
    const signal = mockSignals.at(-1);
    expect(signal.aborted).toBe(false);

    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS - 1);
    });
    expect(signal.aborted).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(signal.aborted).toBe(true);
    expect(result.current.processing).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test('a stream error while the stream is held lets go of it at once', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
  const { emit } = await startTurn(result);
  sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'steer-e', effect: 'steer_queued' });
  await act(async () => {
    await result.current.steering.send(RUN, 'Shorter please');
  });
  await act(async () => {
    emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
  });
  const signal = mockSignals.at(-1);
  expect(signal.aborted).toBe(false);
  await act(async () => {
    emit('stream/error', frame(RUN, 'stream/error', { code: 'X', message: 'gone' }));
  });
  expect(signal.aborted).toBe(true);
  expect(result.current.processing).toBe(false);
});

test('the run to send into is not the one of an earlier turn', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
  const { emit } = await startTurn(result);
  expect(result.current.runningRunId).toBe(RUN);

  // The stream breaks without the turn's end.
  await act(async () => {
    emit('stream/error', frame(RUN, 'stream/error', { code: 'X', message: 'gone' }));
  });
  expect(result.current.runningRunId).toBeNull();

  // A turn paused for the person: nothing to send into until it goes on.
  const second = await startTurn(result);
  expect(result.current.runningRunId).toBe(RUN);
  await act(async () => {
    second.emit('run/paused', frame(RUN, 'run/paused', { reason: 'question' }));
  });
  expect(result.current.runningRunId).toBeNull();

  // A new message: until its run starts, there is no run to send into.
  await act(async () => {
    second.emit('run/resumed', frame(RUN, 'run/resumed', {}));
  });
  expect(result.current.runningRunId).toBe(RUN);
  act(() => {
    result.current.sendMessage({
      displayMessage: { content: 'Next question' },
      apiMessage: { content: 'Next question' },
      params: {}
    });
  });
  expect(result.current.runningRunId).toBeNull();
});

test('after Stop answer, a message that waited comes back as a notice with its text', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    await startTurn(result);
    sendHumanEvent
      .mockResolvedValueOnce({ runId: RUN, seq: 4, id: 'steer-s1', effect: 'steer_queued' })
      .mockResolvedValueOnce({ runId: RUN, seq: 5, id: 'steer-s2', effect: 'steer_queued' });
    await act(async () => {
      await result.current.steering.send(RUN, 'Use the 2025 numbers, not 2024');
      await result.current.steering.send(RUN, 'Read before the stop');
    });
    // The stopped answer's frames never arrive; the chat lists nothing that
    // waits any more, and has the second message as read.
    fetchChat.mockResolvedValue({
      chat: { status: 'active' },
      messages: [{ role: 'user', steer: true, runId: RUN, steerId: 'steer-s2', content: 'x' }],
      pending: [],
      maySteer: true
    });
    await act(async () => {
      result.current.cancelGeneration();
    });
    expect(result.current.steering.dropped).toEqual([]);
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(fetchChat).toHaveBeenCalledWith('chat-1');
    expect(result.current.steering.items).toEqual([]);
    expect(result.current.steering.dropped).toEqual([
      { id: 'steer-s1', text: 'Use the 2025 numbers, not 2024', reason: 'run_stopped' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('a message already read cannot be removed: it leaves the list and a toast says so', async () => {
  const { ToastProvider } = require('../../../client/src/shared/components/ToastHost');
  const { removeHumanEvent } = require('../../../client/src/api');
  const wrapper = ({ children }) => <ToastProvider>{children}</ToastProvider>;
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }), {
    wrapper
  });
  await startTurn(result);
  sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'steer-3', effect: 'steer_queued' });
  await act(async () => {
    await result.current.steering.send(RUN, 'Too late');
  });
  const conflict = Object.assign(new Error('read'), {
    status: 409,
    code: 'STEER_ALREADY_APPLIED'
  });
  removeHumanEvent.mockRejectedValueOnce(conflict);
  await act(async () => {
    await result.current.steering.remove(result.current.steering.items[0]);
  });
  expect(removeHumanEvent).toHaveBeenCalledWith(RUN, 'steer-3');
  expect(result.current.steering.items).toEqual([]);
  expect(document.body).toHaveTextContent('Already read by iHub');
});

test('a message that no longer waits when it is removed (404) leaves the list as removed', async () => {
  const { waitFor } = require('@testing-library/react');
  const { ToastProvider } = require('../../../client/src/shared/components/ToastHost');
  const { AnnouncerProvider } = require('../../../client/src/shared/announce/AnnouncerProvider');
  const { removeHumanEvent } = require('../../../client/src/api');
  const wrapper = ({ children }) => (
    <AnnouncerProvider>
      <ToastProvider>{children}</ToastProvider>
    </AnnouncerProvider>
  );
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }), {
    wrapper
  });
  await startTurn(result);
  sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'steer-4', effect: 'steer_queued' });
  await act(async () => {
    await result.current.steering.send(RUN, 'Gone already');
  });
  removeHumanEvent.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 404 }));
  await act(async () => {
    await result.current.steering.remove(result.current.steering.items[0]);
  });
  expect(result.current.steering.items).toEqual([]);
  expect(result.current.steering.dropped).toEqual([]);
  // After the announcement of the send (the announcer keeps a gap between two).
  await waitFor(
    () =>
      expect(document.querySelector('[data-testid="announcer"]')).toHaveTextContent(
        'Your message was removed'
      ),
    { timeout: 4000 }
  );
});

/**
 * Two messages "afterwards": the first is the next turn (chat-run-2), the
 * second moves into that turn's queue (`steer/queued` under chat-run-2), and the
 * chat's stream follows that turn.
 */
async function leaveTwoAfterwards(result, emit) {
  sendHumanEvent
    .mockResolvedValueOnce({ runId: RUN, seq: 4, id: 'later-1', effect: 'steer_queued' })
    .mockResolvedValueOnce({ runId: RUN, seq: 5, id: 'later-2', effect: 'steer_queued' });
  await act(async () => {
    await result.current.steering.send(RUN, 'Then a summary', 'afterwards');
    await result.current.steering.send(RUN, 'Then a table', 'afterwards');
  });
  // The chat as the server lists it once the next turn runs: the moved message
  // under the run it was sent to.
  fetchChat.mockResolvedValue({
    chat: { status: 'running', activeRunId: 'chat-run-2' },
    messages: [],
    pending: [
      { id: 'later-2', runId: RUN, kind: 'send_after', text: 'Then a table', actions: ['remove'] }
    ],
    maySteer: true
  });
  await act(async () => {
    emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
    emit(
      'steer/applied',
      frame(RUN, 'steer/applied', {
        id: 'later-1',
        kind: 'send_after',
        text: 'Then a summary',
        nextRunId: 'chat-run-2'
      })
    );
    emit(
      'steer/queued',
      frame('chat-run-2', 'steer/queued', {
        id: 'later-2',
        kind: 'send_after',
        text: 'Then a table'
      })
    );
  });
  await act(async () => {
    jest.advanceTimersByTime(1);
  });
  await act(async () => {
    emit(
      'run/started',
      frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
    );
  });
  expect(result.current.runningRunId).toBe('chat-run-2');
  // Still removed under the run it was sent to.
  expect(result.current.steering.items).toEqual([
    expect.objectContaining({ id: 'later-2', runId: RUN, waitsIn: 'chat-run-2' })
  ]);
}

test('a message that moved into the next turn holds that turn’s stream open and becomes the turn after it', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveTwoAfterwards(result, emit);

    await act(async () => {
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    // The moved message still waits for its frame: the stream stays open.
    expect(mockSignals.at(-1).aborted).toBe(false);
    await act(async () => {
      emit(
        'steer/applied',
        frame('chat-run-2', 'steer/applied', {
          id: 'later-2',
          kind: 'send_after',
          text: 'Then a table',
          nextRunId: 'chat-run-3'
        })
      );
    });
    expect(result.current.steering.items).toEqual([]);
    const [question, next] = result.current.messages.slice(-2);
    expect(question).toMatchObject({ role: 'user', content: 'Then a table' });
    expect(next).toMatchObject({ id: 'later-2', role: 'assistant', loading: true });
  } finally {
    jest.useRealTimers();
  }
});

test('Stop during the next turn gives back a message that moved into it', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveTwoAfterwards(result, emit);

    fetchChat.mockReset().mockResolvedValue({
      chat: { status: 'active' },
      messages: [],
      pending: [],
      maySteer: true
    });
    await act(async () => {
      result.current.cancelGeneration();
    });
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(fetchChat).toHaveBeenCalledWith('chat-1');
    expect(result.current.steering.items).toEqual([]);
    expect(result.current.steering.dropped).toEqual([
      { id: 'later-2', text: 'Then a table', reason: 'run_stopped' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('Stop while a message is still being sent gives it back once its answer came', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    await startTurn(result);
    let answer;
    sendHumanEvent.mockReturnValueOnce(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    let sent;
    act(() => {
      sent = result.current.steering.send(RUN, 'Use the 2025 numbers, not 2024');
    });
    expect(result.current.steering.items).toEqual([
      expect.objectContaining({ runId: RUN, sending: true })
    ]);
    fetchChat.mockResolvedValue({
      chat: { status: 'active' },
      messages: [],
      pending: [],
      maySteer: true
    });
    // Stop before the server answered the message.
    await act(async () => {
      result.current.cancelGeneration();
    });
    await act(async () => {
      answer({ runId: RUN, seq: 4, id: 'steer-late', effect: 'steer_queued' });
      await sent;
    });
    expect(result.current.steering.items).toEqual([
      expect.objectContaining({ id: 'steer-late', runId: RUN })
    ]);
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(result.current.steering.items).toEqual([]);
    expect(result.current.steering.dropped).toEqual([
      { id: 'steer-late', text: 'Use the 2025 numbers, not 2024', reason: 'run_stopped' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('after Stop answer, any read of the chat gives a message back, never only the check after the end', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    await startTurn(result);
    sendHumanEvent.mockResolvedValueOnce({
      runId: RUN,
      seq: 4,
      id: 'steer-r',
      effect: 'steer_queued'
    });
    await act(async () => {
      await result.current.steering.send(RUN, 'Use the 2025 numbers');
    });
    fetchChat.mockResolvedValue({
      chat: { status: 'active' },
      messages: [],
      pending: [],
      maySteer: true
    });
    await act(async () => {
      result.current.cancelGeneration();
    });
    // Another read comes first (the page reads the chat for its own reasons).
    await act(async () => {
      await result.current.steering.refresh();
    });
    const notice = [{ id: 'steer-r', text: 'Use the 2025 numbers', reason: 'run_stopped' }];
    expect(result.current.steering.items).toEqual([]);
    expect(result.current.steering.dropped).toEqual(notice);
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(result.current.steering.dropped).toEqual(notice);
  } finally {
    jest.useRealTimers();
  }
});

test('a message whose answer comes after the person moved to another chat is not listed there', async () => {
  const { result, rerender } = renderHook(({ chatId }) => useAppChat({ appId: 'app', chatId }), {
    initialProps: { chatId: 'chat-1' }
  });
  await startTurn(result);
  let answer;
  sendHumanEvent
    .mockReturnValueOnce(
      new Promise(resolve => {
        answer = resolve;
      })
    )
    .mockReturnValueOnce(Promise.reject(Object.assign(new Error('busy'), { status: 503 })));
  let sent;
  act(() => {
    sent = result.current.steering.send(RUN, 'For the first chat');
  });
  let failed;
  act(() => {
    failed = result.current.steering.send(RUN, 'Also for the first chat');
  });
  rerender({ chatId: 'chat-2' });
  expect(result.current.steering.items).toEqual([]);
  let outcome;
  let failure;
  await act(async () => {
    answer({ runId: RUN, seq: 4, id: 'steer-a', effect: 'steer_queued' });
    outcome = await sent;
    failure = await failed;
  });
  expect(outcome).toEqual({ delivered: true, id: 'steer-a' });
  // The caller leaves the new chat's input alone.
  expect(failure).toMatchObject({ delivered: false, chatLeft: true });
  expect(result.current.steering.items).toEqual([]);
});

test('after Stop answer, a chat that still lists the message is asked again until the server settled it', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    await startTurn(result);
    sendHumanEvent.mockResolvedValueOnce({
      runId: RUN,
      seq: 4,
      id: 'steer-w',
      effect: 'steer_queued'
    });
    await act(async () => {
      await result.current.steering.send(RUN, 'Use the 2025 numbers');
    });
    // The server has not let go of the stopped answer at the first look.
    fetchChat
      .mockResolvedValueOnce({
        chat: { status: 'running', activeRunId: RUN },
        messages: [],
        pending: [{ id: 'steer-w', runId: RUN, kind: 'steer', text: 'Use the 2025 numbers' }],
        maySteer: true
      })
      .mockResolvedValue({ chat: { status: 'active' }, messages: [], pending: [], maySteer: true });
    await act(async () => {
      result.current.cancelGeneration();
    });
    const tick = async () => {
      await act(async () => {
        jest.advanceTimersByTime(3000);
      });
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          await Promise.resolve();
        });
      }
    };
    await tick();
    expect(result.current.steering.items.map(item => item.id)).toEqual(['steer-w']);
    expect(result.current.steering.dropped).toEqual([]);
    await tick();
    expect(result.current.steering.items).toEqual([]);
    expect(result.current.steering.dropped).toEqual([
      { id: 'steer-w', text: 'Use the 2025 numbers', reason: 'run_stopped' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

/** Let the awaited steps of the hook run. */
async function flush(times = 5) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

test('a next turn that does not start takes its question and answer off again', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current.messages.find(m => m.id === 'later-1')).toBeTruthy();
    const held = mockSignals.at(-1);
    await act(async () => {
      emit(
        'steer/dropped',
        frame(RUN, 'steer/dropped', {
          id: 'later-1',
          kind: 'send_after',
          text: 'Then a summary',
          reason: 'not_started'
        })
      );
    });
    expect(result.current.messages.some(m => m.id === 'later-1')).toBe(false);
    expect(result.current.messages.some(m => m.content === 'Then a summary')).toBe(false);
    expect(result.current.steering.dropped).toEqual([
      { id: 'later-1', text: 'Then a summary', reason: 'not_started' }
    ]);
    expect(held.aborted).toBe(true);
    expect(result.current.processing).toBe(false);
    // Nothing is re-attached to once the hold would have ended.
    const opened = mockOpenCalls.length;
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await flush();
    expect(mockOpenCalls).toHaveLength(opened);
  } finally {
    jest.useRealTimers();
  }
});

test('a next turn whose start comes in the same read is followed to its end', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    sendHumanEvent.mockResolvedValue({ runId: RUN, seq: 4, id: 'later-1', effect: 'steer_queued' });
    await act(async () => {
      await result.current.steering.send(RUN, 'Then a summary', 'afterwards');
    });
    fetchChat.mockClear();
    await act(async () => {
      emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
      emit(
        'steer/applied',
        frame(RUN, 'steer/applied', {
          id: 'later-1',
          kind: 'send_after',
          text: 'Then a summary',
          nextRunId: 'chat-run-2'
        })
      );
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
    });
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    // What waits behind it was read.
    expect(fetchChat).toHaveBeenCalledWith('chat-1');
    fetchChat.mockClear();
    await act(async () => {
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    await flush();
    // Its end read the transcript.
    expect(fetchChat).toHaveBeenCalledWith('chat-1');
    expect(result.current.processing).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test('Stop before the next turn is followed: it is not re-attached to after the hold', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await act(async () => {
      result.current.cancelGeneration();
    });
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await flush();
    expect(mockOpenCalls.some(url => url.includes('resumeRun='))).toBe(false);
    expect(result.current.processing).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test('Stop while the next turn waits on its ledger cancels the re-attach', async () => {
  jest.useFakeTimers();
  const { fetchWithAuthRetry } = require('../../../client/src/shared/utils/openSseStream');
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    let answerLedger;
    fetchWithAuthRetry.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answerLedger = () => resolve({ ok: false, status: 404, json: async () => ({}) });
        })
    );
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await flush();
    expect(answerLedger).toBeDefined();
    await act(async () => {
      result.current.cancelGeneration();
    });
    await act(async () => {
      answerLedger();
    });
    await flush();
    expect(mockOpenCalls.some(url => url.includes('resumeRun='))).toBe(false);
    expect(result.current.processing).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test('the completion of a next turn made of two messages is told the whole question', async () => {
  jest.useFakeTimers();
  try {
    const onMessageComplete = jest.fn();
    const { result } = renderHook(() =>
      useAppChat({ appId: 'app', chatId: 'chat-1', onMessageComplete })
    );
    const { emit } = await startTurn(result);
    sendHumanEvent
      .mockResolvedValueOnce({ runId: RUN, seq: 4, id: 'part-1', effect: 'steer_queued' })
      .mockResolvedValueOnce({ runId: RUN, seq: 5, id: 'part-2', effect: 'steer_queued' });
    await act(async () => {
      await result.current.steering.send(RUN, 'Also include Q4');
      await result.current.steering.send(RUN, 'In euros');
    });
    await act(async () => {
      emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
    });
    onMessageComplete.mockClear();
    await act(async () => {
      for (const [id, text] of [
        ['part-1', 'Also include Q4'],
        ['part-2', 'In euros']
      ]) {
        emit(
          'steer/applied',
          frame(RUN, 'steer/applied', { id, kind: 'steer', text, nextRunId: 'chat-run-2' })
        );
      }
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'part-1' } })
      );
      emit(
        'step/delta',
        frame('chat-run-2', 'step/delta', { step: 0, kind: 'text', content: 'Done.' })
      );
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    expect(onMessageComplete).toHaveBeenCalledWith('Done.', 'Also include Q4\n\nIn euros');
  } finally {
    jest.useRealTimers();
  }
});

test('the transcript read after a next turn keeps a turn sent while the read was out', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    let answerRead;
    fetchChat.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answerRead = resolve;
        })
    );
    await act(async () => {
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    expect(answerRead).toBeDefined();
    // The person sends the next message while the read is out.
    act(() => {
      result.current.sendMessage({
        displayMessage: { content: 'And a chart' },
        apiMessage: { content: 'And a chart' },
        params: {}
      });
    });
    await act(async () => {
      answerRead({
        chat: { status: 'active' },
        messages: [
          { id: 'm1', role: 'user', content: 'Write the report' },
          { id: 'm2', role: 'assistant', content: 'The report.' }
        ]
      });
    });
    await flush();
    expect(result.current.messages.some(m => m.content === 'And a chart')).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test('a followed next turn that ended before its stream attached settles on the chat read', async () => {
  jest.useFakeTimers();
  const { fetchWithAuthRetry } = require('../../../client/src/shared/utils/openSseStream');
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    // Its ledger has its start; the resumed stream will carry nothing more.
    fetchWithAuthRetry.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({
        items: [
          {
            v: 2,
            seq: 1,
            runId: 'chat-run-2',
            ts: new Date().toISOString(),
            type: 'run/started',
            data: { kind: 'chat' }
          }
        ],
        nextCursor: null
      })
    }));
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await flush();
    expect(mockOpenCalls.at(-1)).toContain('resumeRun=chat-run-2');
    fetchChat.mockReset().mockResolvedValue({ chat: { status: 'active' }, messages: [] });
    await act(async () => {
      mockEmitters.at(-1)('stream/connected', frame('chat-1', 'stream/connected', {}));
    });
    await flush();
    expect(mockSignals.at(-1).aborted).toBe(true);
    expect(result.current.processing).toBe(false);
    // Once to ask about the turn, once for its transcript.
    expect(fetchChat).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

/** Send a message of the person's own, as a new turn. */
function sendOwnMessage(result, content = 'And a chart') {
  act(() => {
    result.current.sendMessage({
      displayMessage: { content },
      apiMessage: { content },
      params: {}
    });
  });
}

test('a message sent before the hold ends cancels the re-attach to the next turn', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    sendOwnMessage(result);
    const ownStream = mockSignals.at(-1);
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await flush();
    expect(mockOpenCalls.some(url => url.includes('resumeRun='))).toBe(false);
    expect(ownStream.aborted).toBe(false);
    expect(result.current.messages.some(m => m.content === 'And a chart')).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test('a message sent while the next turn waits on its ledger cancels the re-attach', async () => {
  jest.useFakeTimers();
  const { fetchWithAuthRetry } = require('../../../client/src/shared/utils/openSseStream');
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    let answerLedger;
    fetchWithAuthRetry.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answerLedger = () => resolve({ ok: false, status: 404, json: async () => ({}) });
        })
    );
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await flush();
    expect(answerLedger).toBeDefined();
    sendOwnMessage(result);
    const ownStream = mockSignals.at(-1);
    await act(async () => {
      answerLedger();
    });
    await flush();
    expect(mockOpenCalls.some(url => url.includes('resumeRun='))).toBe(false);
    expect(ownStream.aborted).toBe(false);
    expect(result.current.processing).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test('the read that checks a followed next turn does not detach a turn sent while it was out', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await act(async () => {
      jest.advanceTimersByTime(TURN_END_HOLD_MS + 1000);
    });
    await flush();
    expect(mockOpenCalls.at(-1)).toContain('resumeRun=chat-run-2');
    let answerRead;
    fetchChat.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answerRead = resolve;
        })
    );
    await act(async () => {
      mockEmitters.at(-1)('stream/connected', frame('chat-1', 'stream/connected', {}));
    });
    expect(answerRead).toBeDefined();
    sendOwnMessage(result);
    const ownStream = mockSignals.at(-1);
    // The followed turn is over by the time the read comes back.
    await act(async () => {
      answerRead({ chat: { status: 'active' }, messages: [] });
    });
    await flush();
    expect(ownStream.aborted).toBe(false);
    expect(result.current.processing).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test('the transcript read after a next turn keeps a message deleted while the read was out off the screen', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    const { emit } = await startTurn(result);
    await leaveNextTurn(result, emit);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    let answerRead;
    fetchChat.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answerRead = resolve;
        })
    );
    await act(async () => {
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    expect(answerRead).toBeDefined();
    // The person deletes the next turn's question while the read is out.
    const question = result.current.messages.find(
      m => m.role === 'user' && m.content === 'Then a summary'
    );
    act(() => {
      result.current.deleteMessage(question.id);
    });
    expect(result.current.messages.some(m => m.content === 'Then a summary')).toBe(false);
    await act(async () => {
      answerRead({
        chat: { status: 'active' },
        messages: [
          { id: 'm1', role: 'user', content: 'Write the report' },
          { id: 'm2', role: 'assistant', content: 'The report.' },
          { id: 'm3', role: 'user', content: 'Then a summary' },
          { id: 'm4', role: 'assistant', content: 'Summary.' }
        ]
      });
    });
    await flush();
    expect(result.current.messages.some(m => m.content === 'Then a summary')).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test('a chat reopened while a message waits for the next turn keeps that turn’s answer when its re-attach read comes back late', async () => {
  const useStoredChatHydration =
    require('../../../client/src/features/chat/hooks/useStoredChatHydration').default;
  const deferred = () => {
    let resolve;
    const promise = new Promise(r => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const question = { id: 'm1', role: 'user', content: 'Write the report' };
  const answer = { id: 'm2', role: 'assistant', content: 'The report.', runId: RUN };
  const next = { id: 'm3', role: 'user', content: 'Then a summary', runId: 'chat-run-2' };
  const nextAnswer = { id: 'm4', role: 'assistant', content: 'Summary.', runId: 'chat-run-2' };
  jest.useFakeTimers();
  try {
    // Reopened while the answer runs and a message waits to be sent after it.
    const reopened = {
      chat: { status: 'running', activeRunId: RUN },
      maySteer: true,
      pending: [{ id: 'later-1', runId: RUN, kind: 'send_after', text: 'Then a summary' }],
      messages: [question]
    };
    fetchChat.mockReset().mockResolvedValue(reopened);
    const { result } = renderHook(() => {
      const chat = useAppChat({ appId: 'app', chatId: 'chat-1' });
      useStoredChatHydration({ chat, chatId: 'chat-1' });
      return chat;
    });
    await flush();
    // What waits, as the chat page takes it from the same read.
    act(() => {
      result.current.steering.adopt(reopened);
    });
    expect(mockOpenCalls.at(-1)).toContain(`resumeRun=${RUN}`);
    const emit = mockEmitters.at(-1);
    await act(async () => {
      emit('stream/connected', frame('chat-1', 'stream/connected', {}));
      emit('run/started', frame(RUN, 'run/started', { kind: 'chat' }));
      emit(
        'step/delta',
        frame(RUN, 'step/delta', { step: 0, kind: 'text', content: 'The report.' })
      );
    });

    // The answer ends: the re-attach's read goes out; the server starts the
    // next turn of the waiting message at once, on the same stream.
    const settledRead = deferred();
    fetchChat.mockImplementationOnce(() => settledRead.promise);
    await act(async () => {
      emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
      emit(
        'steer/applied',
        frame(RUN, 'steer/applied', {
          id: 'later-1',
          kind: 'send_after',
          text: 'Then a summary',
          nextRunId: 'chat-run-2'
        })
      );
    });
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await flush();

    // The next turn draws and ends; its end reads the transcript as well.
    const answerRead = deferred();
    fetchChat.mockImplementationOnce(() => answerRead.promise);
    await act(async () => {
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
      emit(
        'step/delta',
        frame('chat-run-2', 'step/delta', { step: 0, kind: 'text', content: 'Summary.' })
      );
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    await flush();
    expect(result.current.messages.find(m => m.id === 'later-1')).toMatchObject({
      role: 'assistant',
      content: 'Summary.'
    });

    // The re-attach's read was answered while the next turn was stored without
    // its answer; it comes back only now, after the next turn's read went out.
    await act(async () => {
      settledRead.resolve({
        chat: { status: 'running', activeRunId: 'chat-run-2' },
        messages: [question, answer, next]
      });
    });
    await flush();
    await act(async () => {
      answerRead.resolve({
        chat: { status: 'active' },
        messages: [question, answer, next, nextAnswer]
      });
    });
    await flush();

    expect(result.current.messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: 'user', content: 'Write the report' },
      { role: 'assistant', content: 'The report.' },
      { role: 'user', content: 'Then a summary' },
      { role: 'assistant', content: 'Summary.' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('a chat read that comes back before the next turn’s question is painted does not take it off the screen', async () => {
  const useStoredChatHydration =
    require('../../../client/src/features/chat/hooks/useStoredChatHydration').default;
  const question = { id: 'm1', role: 'user', content: 'Write the report' };
  const answer = { id: 'm2', role: 'assistant', content: 'The report.', runId: RUN };
  const next = { id: 'm3', role: 'user', content: 'Then a summary', runId: 'chat-run-2' };
  const nextAnswer = { id: 'm4', role: 'assistant', content: 'Summary.', runId: 'chat-run-2' };
  jest.useFakeTimers();
  try {
    const reopened = {
      chat: { status: 'running', activeRunId: RUN },
      maySteer: true,
      pending: [{ id: 'later-1', runId: RUN, kind: 'send_after', text: 'Then a summary' }],
      messages: [question]
    };
    fetchChat.mockReset().mockResolvedValue(reopened);
    const { result } = renderHook(() => {
      const chat = useAppChat({ appId: 'app', chatId: 'chat-1' });
      useStoredChatHydration({ chat, chatId: 'chat-1' });
      return chat;
    });
    await flush();
    act(() => {
      result.current.steering.adopt(reopened);
    });
    const emit = mockEmitters.at(-1);
    await act(async () => {
      emit('stream/connected', frame('chat-1', 'stream/connected', {}));
      emit('run/started', frame(RUN, 'run/started', { kind: 'chat' }));
    });

    // The answer ends; the read for it is served before the next question is stored.
    const reads = [];
    fetchChat.mockImplementation(() => new Promise(resolve => reads.push(resolve)));
    await act(async () => {
      emit('run/ended', frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' }));
    });
    expect(reads).toHaveLength(1);
    // All of it between two renders (`act` renders at its end): the frame that
    // places the next question, the late read, and a next turn that ends at once.
    await act(async () => {
      emit(
        'steer/applied',
        frame(RUN, 'steer/applied', {
          id: 'later-1',
          kind: 'send_after',
          text: 'Then a summary',
          nextRunId: 'chat-run-2'
        })
      );
      reads.shift()({
        chat: { status: 'running', activeRunId: 'chat-run-2' },
        messages: [question, answer]
      });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
      emit(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    expect(result.current.messages.map(m => m.content)).toContain('Then a summary');

    // The read after the next turn has its answer.
    await act(async () => {
      for (const respond of reads.splice(0)) {
        respond({ chat: { status: 'active' }, messages: [question, answer, next, nextAnswer] });
      }
    });
    await flush();
    expect(result.current.messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: 'user', content: 'Write the report' },
      { role: 'assistant', content: 'The report.' },
      { role: 'user', content: 'Then a summary' },
      { role: 'assistant', content: 'Summary.' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('a chat reopened while a message waits follows the next turn when its stream connects after the answer ended', async () => {
  const useStoredChatHydration =
    require('../../../client/src/features/chat/hooks/useStoredChatHydration').default;
  const deferred = () => {
    let resolve;
    const promise = new Promise(r => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const question = { id: 'm1', role: 'user', content: 'Write the report' };
  const answer = { id: 'm2', role: 'assistant', content: 'The report.', runId: RUN };
  const next = { id: 'm3', role: 'user', content: 'Then a summary', runId: 'chat-run-2' };
  const nextAnswer = { id: 'm4', role: 'assistant', content: 'Summary.', runId: 'chat-run-2' };
  jest.useFakeTimers();
  try {
    // Reopened while the answer runs and a message waits to be sent after it.
    const reopened = {
      chat: { status: 'running', activeRunId: RUN },
      maySteer: true,
      pending: [{ id: 'later-1', runId: RUN, kind: 'send_after', text: 'Then a summary' }],
      messages: [question]
    };
    fetchChat.mockReset().mockResolvedValue(reopened);
    const { result } = renderHook(() => {
      const chat = useAppChat({ appId: 'app', chatId: 'chat-1' });
      useStoredChatHydration({ chat, chatId: 'chat-1' });
      return chat;
    });
    await flush();
    act(() => {
      result.current.steering.adopt(reopened);
    });
    expect(mockOpenCalls.at(-1)).toContain(`resumeRun=${RUN}`);
    const emit = mockEmitters.at(-1);

    // The answer ended, and the next turn started, before the re-attach's
    // stream was registered: its end and the `steer/applied` that announced the
    // next turn are not on it. The stream connects into the next turn's frames.
    const runningNext = {
      chat: { status: 'running', activeRunId: 'chat-run-2' },
      maySteer: true,
      pending: [],
      messages: [question, answer, next]
    };
    // Two chat reads go out: one once the stream connects, one for the frame
    // of a run this page cannot place. The first that comes back decides.
    const connectRead = deferred();
    fetchChat
      .mockImplementationOnce(() => connectRead.promise)
      .mockImplementationOnce(() => connectRead.promise);
    fetchChat.mockResolvedValue(runningNext);
    await act(async () => {
      emit('stream/connected', frame('chat-1', 'stream/connected', {}));
      emit(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
      emit(
        'step/delta',
        frame('chat-run-2', 'step/delta', { step: 0, kind: 'text', content: 'Summ' })
      );
    });
    await flush();
    // A run this page does not know draws into no message.
    expect(result.current.messages.some(m => m.content?.includes('Summ'))).toBe(false);

    // The chat read says the re-attached answer is over and the next one runs:
    // the transcript is read and the next turn is re-attached to. That read is
    // slow: the re-attach waits for it, or its placeholder would make the read
    // keep off the transcript and the next turn's question would be missing.
    const transcriptRead = deferred();
    fetchChat.mockImplementationOnce(() => transcriptRead.promise);
    await act(async () => {
      connectRead.resolve(runningNext);
    });
    await flush();
    expect(mockOpenCalls.at(-1)).not.toContain('resumeRun=chat-run-2');
    await act(async () => {
      transcriptRead.resolve(runningNext);
    });
    await flush();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await flush();
    expect(mockOpenCalls.at(-1)).toContain('resumeRun=chat-run-2');
    const emitNext = mockEmitters.at(-1);
    await act(async () => {
      emitNext('stream/connected', frame('chat-1', 'stream/connected', {}));
      emitNext(
        'run/started',
        frame('chat-run-2', 'run/started', { kind: 'chat', refs: { messageId: 'later-1' } })
      );
      emitNext(
        'step/delta',
        frame('chat-run-2', 'step/delta', { step: 0, kind: 'text', content: 'Summary.' })
      );
    });
    await flush();
    // While the next turn still streams, its question (from the transcript read
    // before the re-attach) stands above its answer.
    expect(result.current.messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: 'user', content: 'Write the report' },
      { role: 'assistant', content: 'The report.' },
      { role: 'user', content: 'Then a summary' },
      { role: 'assistant', content: 'Summary.' }
    ]);
    fetchChat.mockResolvedValue({
      chat: { status: 'active' },
      maySteer: true,
      pending: [],
      messages: [question, answer, next, nextAnswer]
    });
    await act(async () => {
      emitNext(
        'run/ended',
        frame('chat-run-2', 'run/ended', { status: 'completed', finishReason: 'stop' })
      );
    });
    await flush();

    expect(result.current.messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: 'user', content: 'Write the report' },
      { role: 'assistant', content: 'The report.' },
      { role: 'user', content: 'Then a summary' },
      { role: 'assistant', content: 'Summary.' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('a chat reopened while its answer ends follows the next turn whose answer is not stored yet', async () => {
  const useStoredChatHydration =
    require('../../../client/src/features/chat/hooks/useStoredChatHydration').default;
  const { fetchWithAuthRetry } = require('../../../client/src/shared/utils/openSseStream');
  const question = { id: 'm1', role: 'user', content: 'Write the report' };
  const answer = { id: 'm2', role: 'assistant', content: 'The report.', runId: RUN };
  const next = { id: 'm3', role: 'user', content: 'Then a summary', runId: 'chat-run-2' };
  const nextAnswer = { id: 'm4', role: 'assistant', content: 'Summary.', runId: 'chat-run-2' };
  // The answer ended while the page reopened: its ledger, replayed first, has the end.
  const ledger = [
    frame(RUN, 'run/started', { kind: 'chat' }),
    frame(RUN, 'run/ended', { status: 'completed', finishReason: 'stop' })
  ];
  fetchWithAuthRetry.mockImplementationOnce(async () => ({
    ok: true,
    json: async () => ({ items: ledger, nextCursor: null })
  }));
  fetchChat
    .mockReset()
    .mockResolvedValueOnce({
      chat: { status: 'running', activeRunId: RUN },
      messages: [question]
    })
    // The read after the end: the next turn has its question stored, not its answer.
    .mockResolvedValueOnce({
      chat: { status: 'running', activeRunId: 'chat-run-2' },
      messages: [question, answer, next]
    })
    .mockResolvedValue({
      chat: { status: 'active' },
      messages: [question, answer, next, nextAnswer]
    });
  const { result } = renderHook(() => {
    const chat = useAppChat({ appId: 'app', chatId: 'chat-1' });
    useStoredChatHydration({ chat, chatId: 'chat-1' });
    return chat;
  });
  await flush();
  await flush();
  expect(mockOpenCalls).toEqual([expect.stringContaining('resumeRun=chat-run-2')]);

  // The next turn ended before that stream connected: the chat is asked.
  await act(async () => {
    mockEmitters.at(-1)('stream/connected', frame('chat-1', 'stream/connected', {}));
  });
  await flush();
  expect(result.current.messages.map(({ role, content }) => ({ role, content }))).toEqual([
    { role: 'user', content: 'Write the report' },
    { role: 'assistant', content: 'The report.' },
    { role: 'user', content: 'Then a summary' },
    { role: 'assistant', content: 'Summary.' }
  ]);
  expect(result.current.processing).toBe(false);
});

describe('a turn this page sends after reopening a running chat', () => {
  /** Reopen the chat while RUN runs and bring the re-attach's stream up. */
  async function reopenRunning() {
    const useStoredChatHydration =
      require('../../../client/src/features/chat/hooks/useStoredChatHydration').default;
    const reopened = {
      chat: { status: 'running', activeRunId: RUN },
      maySteer: true,
      pending: [],
      messages: [{ id: 'm1', role: 'user', content: 'Write the report' }]
    };
    fetchChat.mockReset().mockResolvedValue(reopened);
    const hook = renderHook(() => {
      const chat = useAppChat({ appId: 'app', chatId: 'chat-1' });
      useStoredChatHydration({ chat, chatId: 'chat-1' });
      return chat;
    });
    await flush();
    expect(mockOpenCalls.at(-1)).toContain(`resumeRun=${RUN}`);
    const emit = mockEmitters.at(-1);
    await act(async () => {
      emit('stream/connected', frame('chat-1', 'stream/connected', {}));
      emit('run/started', frame(RUN, 'run/started', { kind: 'chat' }));
      emit('step/delta', frame(RUN, 'step/delta', { step: 0, kind: 'text', content: 'The rep' }));
    });
    await flush();
    return hook;
  }

  test.each([
    ['after Stop', true],
    ['while the re-attached answer runs', false]
  ])(
    'is not taken for a stray run when its first frame is run/queued (%s)',
    async (_label, stopFirst) => {
      const { result } = await reopenRunning();
      if (stopFirst) {
        act(() => {
          result.current.cancelGeneration();
        });
      }
      act(() => {
        result.current.sendMessage({
          displayMessage: { content: 'Then a summary' },
          apiMessage: { content: 'Then a summary' },
          params: {}
        });
      });
      await flush();
      const streams = mockOpenCalls.length;
      const reads = fetchChat.mock.calls.length;
      const exchangeId = result.current.messages.at(-1).id;
      const emit = mockEmitters.at(-1);
      await act(async () => {
        emit('stream/connected', frame('chat-1', 'stream/connected', {}));
        // The job could not start at once: the turn waits for a place.
        emit(
          'run/queued',
          frame('chat-run-9', 'run/queued', { kind: 'chat', refs: { messageId: exchangeId } })
        );
      });
      await flush();
      await act(async () => {
        emit(
          'run/started',
          frame('chat-run-9', 'run/started', { kind: 'chat', refs: { messageId: exchangeId } })
        );
        emit(
          'step/delta',
          frame('chat-run-9', 'step/delta', { step: 0, kind: 'text', content: 'Summary.' })
        );
      });
      await flush();

      // The page's own turn: no chat read, no re-attach, drawn into its answer.
      expect(fetchChat.mock.calls.length).toBe(reads);
      expect(mockOpenCalls.length).toBe(streams);
      expect(result.current.messages.at(-1)).toMatchObject({
        id: exchangeId,
        role: 'assistant',
        content: 'Summary.'
      });
      if (stopFirst) {
        expect(
          result.current.messages.some(m => m.content?.includes('[Generation cancelled]'))
        ).toBe(true);
      }
    }
  );

  test.each([
    ['after Stop', true],
    ['while the re-attached answer runs', false]
  ])(
    'ends the follow of the re-attached run: its end on the new stream settles nothing (%s)',
    async (_label, stopFirst) => {
      // The chat read once the stream connects: the re-attached answer runs.
      fetchChat.mockResolvedValue({ chat: { status: 'running', activeRunId: RUN }, messages: [] });
      const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
      const onSettled = jest.fn();
      await act(async () => {
        await result.current.reattachToRun(RUN, { onSettled });
      });
      expect(mockOpenCalls.at(-1)).toContain(`resumeRun=${RUN}`);
      const attached = mockEmitters.at(-1);
      await act(async () => {
        attached('stream/connected', frame('chat-1', 'stream/connected', {}));
        attached('run/started', frame(RUN, 'run/started', { kind: 'chat' }));
        attached(
          'step/delta',
          frame(RUN, 'step/delta', { step: 0, kind: 'text', content: 'The rep' })
        );
      });
      if (stopFirst) {
        act(() => {
          result.current.cancelGeneration();
        });
      }
      act(() => {
        result.current.sendMessage({
          displayMessage: { content: 'Then a summary' },
          apiMessage: { content: 'Then a summary' },
          params: {}
        });
      });
      await flush();
      const emit = mockEmitters.at(-1);
      expect(emit).not.toBe(attached);
      // The chat's stream carries the end of the run re-attached to as well:
      // it is no longer followed, so it neither settles it (no re-read of the
      // transcript under the page's own turn) nor counts as the followed run.
      await act(async () => {
        emit('stream/connected', frame('chat-1', 'stream/connected', {}));
        emit('run/ended', frame(RUN, 'run/ended', { status: 'cancelled', finishReason: 'stop' }));
      });
      await flush();
      expect(onSettled).not.toHaveBeenCalled();
    }
  );
});

test('a workflow started inside the re-attached turn is drawn even before that turn’s start is folded', async () => {
  const useStoredChatHydration =
    require('../../../client/src/features/chat/hooks/useStoredChatHydration').default;
  const reopened = {
    chat: { status: 'running', activeRunId: RUN },
    maySteer: true,
    pending: [],
    messages: [{ id: 'm1', role: 'user', content: 'Write the report' }]
  };
  fetchChat.mockReset().mockResolvedValue(reopened);
  const { result } = renderHook(() => {
    const chat = useAppChat({ appId: 'app', chatId: 'chat-1' });
    useStoredChatHydration({ chat, chatId: 'chat-1' });
    return chat;
  });
  await flush();
  expect(mockOpenCalls.at(-1)).toContain(`resumeRun=${RUN}`);
  const reads = fetchChat.mock.calls.length;
  const streams = mockOpenCalls.length;
  const emit = mockEmitters.at(-1);
  // The stream comes in past the re-attached run's own start: a child of it is first.
  await act(async () => {
    emit('stream/connected', frame('chat-1', 'stream/connected', {}));
    emit('run/started', frame('wf-run-1', 'run/started', { kind: 'workflow', parentRunId: RUN }));
  });
  await flush();

  // One chat read, the one every re-attach makes once its stream connects.
  expect(fetchChat.mock.calls.length).toBe(reads + 1);
  expect(mockOpenCalls.length).toBe(streams);
  expect(result.current.processing).toBe(true);
});

/** A promise and the function that resolves it. */
const deferred = () => {
  let resolve;
  const promise = new Promise(r => {
    resolve = r;
  });
  return { promise, resolve };
};

describe('a transcript read that a later one overtook', () => {
  test.each([
    ['with its messages', true],
    ['whose body has no messages', false]
  ])(
    'hands its caller the chat the later read gave, never its own (%s)',
    async (_label, withMessages) => {
      fetchChat.mockReset().mockResolvedValue({ chat: { status: 'active' }, messages: [] });
      const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
      await flush();
      const first = deferred();
      const second = deferred();
      fetchChat.mockImplementationOnce(() => first.promise);
      fetchChat.mockImplementationOnce(() => second.promise);
      let firstResult;
      let secondResult;
      await act(async () => {
        // A re-attach's read, then the scheduled run's reload while it is out.
        const a = result.current.rereadStoredChat().then(r => {
          firstResult = r;
        });
        const b = result.current.rereadStoredChat().then(r => {
          secondResult = r;
        });
        first.resolve({
          chat: { status: 'running', pendingConnect: { id: 'old' } },
          ...(withMessages ? { messages: [{ id: 'old-1', role: 'user', content: 'Old' }] } : {})
        });
        second.resolve({
          chat: { status: 'active', pendingConnect: { id: 'new' } },
          messages: [{ id: 'm1', role: 'user', content: 'Write the report' }]
        });
        await Promise.all([a, b]);
      });

      // The overtaken read is not applied; its caller gets the newer chat,
      // with the call that waits for a connection as that read found it.
      expect(secondResult).toMatchObject({ chat: { pendingConnect: { id: 'new' } } });
      expect(firstResult).toBe(secondResult);
      expect(result.current.messages.map(m => m.id)).toEqual(['m1']);
    }
  );

  test('that comes back after the later read hands its caller that read too', async () => {
    fetchChat.mockReset().mockResolvedValue({ chat: { status: 'active' }, messages: [] });
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    await flush();
    const first = deferred();
    const second = deferred();
    fetchChat.mockImplementationOnce(() => first.promise);
    fetchChat.mockImplementationOnce(() => second.promise);
    let firstResult;
    await act(async () => {
      const a = result.current.rereadStoredChat().then(r => {
        firstResult = r;
      });
      const b = result.current.rereadStoredChat();
      second.resolve({ chat: { status: 'active', pendingConnect: { id: 'new' } }, messages: [] });
      await b;
      first.resolve({ chat: { status: 'running', pendingConnect: { id: 'old' } }, messages: [] });
      await a;
    });
    expect(firstResult).toMatchObject({ chat: { pendingConnect: { id: 'new' } } });
  });

  test('that fails hands its caller the chat the later read gave', async () => {
    fetchChat.mockReset().mockResolvedValue({ chat: { status: 'active' }, messages: [] });
    const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
    await flush();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let rejectFirst;
    const second = deferred();
    fetchChat.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        })
    );
    fetchChat.mockImplementationOnce(() => second.promise);
    let firstResult;
    let secondResult;
    try {
      await act(async () => {
        const a = result.current.rereadStoredChat().then(r => {
          firstResult = r;
        });
        const b = result.current.rereadStoredChat().then(r => {
          secondResult = r;
        });
        rejectFirst(new Error('network down'));
        second.resolve({
          chat: { status: 'active', pendingConnect: { id: 'new' } },
          messages: [{ id: 'm1', role: 'user', content: 'Write the report' }]
        });
        await Promise.all([a, b]);
      });
    } finally {
      warn.mockRestore();
    }

    // The failed read was overtaken: its caller gets the newer chat, with the
    // call that waits for a connection, instead of null.
    expect(secondResult).toMatchObject({ chat: { pendingConnect: { id: 'new' } } });
    expect(firstResult).toBe(secondResult);
    expect(result.current.messages.map(m => m.id)).toEqual(['m1']);
  });
});

test('a transcript read during which a turn was sent reports nothing to its caller', async () => {
  fetchChat.mockReset().mockResolvedValue({ chat: { status: 'active' }, messages: [] });
  const { result } = renderHook(() => useAppChat({ appId: 'app', chatId: 'chat-1' }));
  await flush();
  const read = deferred();
  fetchChat.mockImplementationOnce(() => read.promise);
  let readResult;
  let pending;
  act(() => {
    pending = result.current.rereadStoredChat().then(r => {
      readResult = r;
    });
  });
  act(() => {
    result.current.sendMessage({
      displayMessage: { content: 'And a chart' },
      apiMessage: { content: 'And a chart' },
      params: {}
    });
  });
  await act(async () => {
    read.resolve({
      chat: { status: 'running', pendingConnect: { id: 'stale' } },
      messages: [{ id: 'm1', role: 'user', content: 'Write the report' }]
    });
    await pending;
  });

  // Not applied, and its chat (a call waiting from before the send) not handed on.
  expect(readResult).toBeNull();
  expect(result.current.messages.some(m => m.content === 'And a chart')).toBe(true);
});
