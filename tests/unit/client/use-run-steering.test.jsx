// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderHook, act } from '@testing-library/react';

/**
 * `useRunSteering` on its own, for the orders of frames, answers and reads the
 * chat hook's tests do not reach:
 *
 * - a next turn that does not start gives the text of its question back, once;
 * - a read that began before a message was listed does not take it off;
 * - a send that finishes after the last check after Stop is checked again;
 * - an answer that ended on its own and lost the drop frame gives the text
 *   back, unless the stored chat has it as a question;
 * - what a removal says belongs to the chat it was removed in.
 */

jest.mock('uuid', () => ({ __esModule: true, v4: () => 'temp' }));
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t: (key, def) => (typeof def === 'string' ? def : key) })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));
const mockShowToast = jest.fn();
jest.mock('../../../client/src/shared/components/ToastHost', () => ({
  __esModule: true,
  useToasts: () => ({ show: mockShowToast })
}));
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchChat: jest.fn(),
  sendHumanEvent: jest.fn(),
  removeHumanEvent: jest.fn()
}));

const useRunSteering = require('../../../client/src/features/chat/hooks/useRunSteering').default;
const { SETTLE_CHECK_MS } = require('../../../client/src/features/chat/hooks/useRunSteering');
const { fetchChat, sendHumanEvent, removeHumanEvent } = require('../../../client/src/api');

const RUN = 'run-1';
const frame = (type, data, runId = RUN) => ({ v: 2, runId, type, data });

/** A promise and the function that resolves it. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockAnnounce.mockReset();
  mockShowToast.mockReset();
  fetchChat
    .mockReset()
    .mockResolvedValue({ chat: { status: 'active' }, messages: [], pending: [] });
  sendHumanEvent.mockReset();
  removeHumanEvent.mockReset();
});

test('a next turn that does not start gives the text of its question back, once', () => {
  const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
  const sent = { id: 'later-1', kind: 'send_after', text: 'Then a summary' };
  act(() => {
    result.current.onFrame(frame('steer/queued', sent));
    result.current.onFrame(frame('steer/applied', { ...sent, nextRunId: 'run-2' }));
  });
  expect(result.current.items).toEqual([]);
  expect(result.current.dropped).toEqual([]);
  act(() => {
    result.current.onFrame(frame('steer/dropped', { ...sent, reason: 'not_started' }));
    result.current.onFrame(frame('steer/dropped', { ...sent, reason: 'not_started' }));
  });
  expect(result.current.dropped).toEqual([
    { id: 'later-1', text: 'Then a summary', reason: 'not_started' }
  ]);
  expect(
    mockAnnounce.mock.calls.filter(([text]) => text === 'Your message was not delivered')
  ).toHaveLength(1);
});

test('a read that began before a message was listed does not take it off', async () => {
  const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
  const read = deferred();
  fetchChat.mockReturnValueOnce(read.promise);
  let refreshing;
  act(() => {
    refreshing = result.current.refresh();
  });
  sendHumanEvent.mockResolvedValue({ id: 'steer-1' });
  await act(async () => {
    await result.current.send(RUN, 'Use the 2025 numbers');
  });
  expect(result.current.items.map(item => item.id)).toEqual(['steer-1']);
  // The read was answered before the message was sent: it lists nothing.
  await act(async () => {
    read.resolve({
      chat: { status: 'running', activeRunId: RUN },
      messages: [],
      pending: [],
      maySteer: true
    });
    await refreshing;
  });
  expect(result.current.items).toEqual([
    expect.objectContaining({ id: 'steer-1', actions: ['remove'] })
  ]);
  // A read that began after it does settle it.
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.items).toEqual([]);
});

test('a send that finishes after the last check after Stop is checked again', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
    const post = deferred();
    sendHumanEvent.mockReturnValueOnce(post.promise);
    let sending;
    act(() => {
      sending = result.current.send(RUN, 'Use the 2025 numbers');
    });
    act(() => {
      result.current.checkAfterEnd(RUN, { reason: 'run_stopped' });
    });
    // Every check passes while the message is still being sent.
    for (let check = 0; check < 6; check++) {
      await act(async () => {
        jest.advanceTimersByTime(SETTLE_CHECK_MS);
        await Promise.resolve();
      });
    }
    expect(result.current.dropped).toEqual([]);
    // Its answer comes now; the stopped answer never read it.
    await act(async () => {
      post.resolve({ id: 'steer-1' });
      await sending;
    });
    await act(async () => {
      jest.advanceTimersByTime(SETTLE_CHECK_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.dropped).toEqual([
      { id: 'steer-1', text: 'Use the 2025 numbers', reason: 'run_stopped' }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('an answer that ended on its own and lost the drop frame gives the text back', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
    sendHumanEvent.mockResolvedValue({ id: 'steer-1' });
    await act(async () => {
      await result.current.send(RUN, 'Use the 2025 numbers');
    });
    act(() => {
      result.current.checkAfterEnd(RUN);
    });
    // A temporary chat: the server dropped it (`temporary_chat`); the frame did not come.
    await act(async () => {
      jest.advanceTimersByTime(SETTLE_CHECK_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.items).toEqual([]);
    expect(result.current.dropped).toEqual([
      { id: 'steer-1', text: 'Use the 2025 numbers', reason: null }
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('an answer that ended on its own and left the message as the next question gives nothing back', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
    sendHumanEvent
      .mockResolvedValueOnce({ id: 'steer-1' })
      .mockResolvedValueOnce({ id: 'steer-2' });
    await act(async () => {
      await result.current.send(RUN, 'Use the 2025 numbers');
      await result.current.send(RUN, 'And in euros');
    });
    act(() => {
      result.current.checkAfterEnd(RUN);
    });
    // The two steers are one question, named by the first; the next turn is over.
    fetchChat.mockResolvedValue({
      chat: { status: 'active' },
      messages: [
        {
          role: 'user',
          content: 'Use the 2025 numbers\n\nAnd in euros',
          clientMessageId: 'steer-1'
        }
      ],
      pending: []
    });
    await act(async () => {
      jest.advanceTimersByTime(SETTLE_CHECK_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.items).toEqual([]);
    expect(result.current.dropped).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});

test('what a removal says belongs to the chat it was removed in', async () => {
  const { result, rerender } = renderHook(({ chatId }) => useRunSteering({ chatId }), {
    initialProps: { chatId: 'chat-1' }
  });
  sendHumanEvent.mockResolvedValue({ id: 'steer-1' });
  await act(async () => {
    await result.current.send(RUN, 'Use the 2025 numbers');
  });
  mockAnnounce.mockReset();
  const removal = deferred();
  removeHumanEvent.mockReturnValueOnce(removal.promise);
  let removing;
  act(() => {
    removing = result.current.remove(result.current.items[0]);
  });
  rerender({ chatId: 'chat-2' });
  await act(async () => {
    removal.reject(Object.assign(new Error('applied'), { status: 409 }));
    await removing;
  });
  expect(mockShowToast).not.toHaveBeenCalled();
  expect(mockAnnounce).not.toHaveBeenCalled();
});

test('a read taken by the caller with the revision from when it began keeps what was listed meanwhile', async () => {
  const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
  const since = result.current.revision();
  sendHumanEvent.mockResolvedValue({ id: 'steer-1' });
  await act(async () => {
    await result.current.send(RUN, 'Use the 2025 numbers');
  });
  const body = { chat: { status: 'running', activeRunId: RUN }, messages: [], pending: [] };
  act(() => result.current.adopt(body, { since }));
  expect(result.current.items.map(item => item.id)).toEqual(['steer-1']);
  act(() => result.current.adopt(body, { since: result.current.revision() }));
  expect(result.current.items).toEqual([]);
});

test('a read that began before a message was accepted keeps it after a later read listed it', async () => {
  const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
  // Read A begins before the message is accepted.
  const readA = deferred();
  fetchChat.mockReturnValueOnce(readA.promise);
  let refreshingA;
  act(() => {
    refreshingA = result.current.refresh();
  });
  sendHumanEvent.mockResolvedValue({ id: 'steer-1' });
  await act(async () => {
    await result.current.send(RUN, 'Use the 2025 numbers');
  });
  // Read B begins after it and lists it.
  const listing = {
    id: 'steer-1',
    runId: RUN,
    kind: 'steer',
    text: 'Use the 2025 numbers',
    actions: ['remove']
  };
  fetchChat.mockResolvedValueOnce({
    chat: { status: 'running', activeRunId: RUN },
    messages: [],
    pending: [listing],
    maySteer: true
  });
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.items.map(item => item.id)).toEqual(['steer-1']);
  // Read A comes back last, with the queue as it was before the message.
  await act(async () => {
    readA.resolve({
      chat: { status: 'running', activeRunId: RUN },
      messages: [],
      pending: [],
      maySteer: true
    });
    await refreshingA;
  });
  expect(result.current.items).toEqual([
    expect.objectContaining({ id: 'steer-1', actions: ['remove'] })
  ]);
});

test('a row only a read listed is kept by a read that began before it', async () => {
  const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
  const readA = deferred();
  fetchChat.mockReturnValueOnce(readA.promise);
  let refreshingA;
  act(() => {
    refreshingA = result.current.refresh();
  });
  fetchChat.mockResolvedValueOnce({
    chat: { status: 'running', activeRunId: RUN },
    messages: [],
    pending: [{ id: 'steer-9', runId: RUN, kind: 'steer', text: 'From the other tab' }],
    maySteer: true
  });
  await act(async () => {
    await result.current.refresh();
  });
  await act(async () => {
    readA.resolve({ chat: { status: 'running', activeRunId: RUN }, messages: [], pending: [] });
    await refreshingA;
  });
  expect(result.current.items.map(item => item.id)).toEqual(['steer-9']);
});

test('a next turn that runs without the message yet does not count it as delivered', async () => {
  const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
  sendHumanEvent.mockResolvedValue({ id: 'steer-1' });
  await act(async () => {
    await result.current.send(RUN, 'Use the 2025 numbers');
  });
  const ended = { runId: RUN, reason: null };
  // The server took the leftover and claimed the chat for the next turn, but
  // has not handed the message on to it: not queued there, no question stored.
  act(() =>
    result.current.adopt(
      { chat: { status: 'running', activeRunId: 'run-2' }, messages: [], pending: [] },
      { ended }
    )
  );
  expect(result.current.items.map(item => item.id)).toEqual(['steer-1']);
  expect(result.current.dropped).toEqual([]);
  // The next turn did not start and its drop frame was missed: the text comes back.
  act(() =>
    result.current.adopt({ chat: { status: 'active' }, messages: [], pending: [] }, { ended })
  );
  expect(result.current.items).toEqual([]);
  expect(result.current.dropped).toEqual([
    { id: 'steer-1', text: 'Use the 2025 numbers', reason: null }
  ]);
});

test('a next turn that runs with the message as its question settles it', async () => {
  const { result } = renderHook(() => useRunSteering({ chatId: 'chat-1' }));
  sendHumanEvent.mockResolvedValue({ id: 'steer-1' });
  await act(async () => {
    await result.current.send(RUN, 'Use the 2025 numbers');
  });
  act(() =>
    result.current.adopt(
      {
        chat: { status: 'running', activeRunId: 'run-2' },
        messages: [{ role: 'user', clientMessageId: 'steer-1', content: 'Use the 2025 numbers' }],
        pending: []
      },
      { ended: { runId: RUN, reason: null } }
    )
  );
  expect(result.current.items).toEqual([]);
  expect(result.current.dropped).toEqual([]);
});

describe('goneAfterEnd after an answer that ended on its own', () => {
  const { goneAfterEnd } = require('../../../client/src/features/chat/hooks/useRunSteering');
  const item = (id, kind) => ({ id, runId: RUN, kind, text: `text of ${id}` });

  test('only the steers joined into the stored question count as sent', () => {
    // The question was made of a and b; c was sent after this answer and d
    // after c: they were never asked.
    const items = [
      item('a', 'steer'),
      item('b', 'steer'),
      item('c', 'send_after'),
      item('d', 'steer')
    ];
    const readModel = {
      chat: { status: 'active' },
      messages: [{ role: 'user', clientMessageId: 'a', content: 'text of a\n\ntext of b' }]
    };
    const result = goneAfterEnd({
      items,
      listed: [],
      readModel,
      ended: { runId: RUN, reason: null },
      settled: new Set()
    });
    expect(result.gone).toEqual(['a', 'b', 'c', 'd']);
    expect(result.notDelivered.map(entry => entry.id)).toEqual(['c', 'd']);
  });
});
