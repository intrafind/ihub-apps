// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderHook, act } from '@testing-library/react';

/**
 * The timers of `useEventSource` belong to the stream that set them: a GET
 * that is let go of for a turn's POST (a new turn sent while the GET is still
 * held past the end of the answer) must not clear the POST's accept timeout
 * once it finishes unwinding, or a POST that never gets its response headers
 * is never found lost.
 */

jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  checkAppChatStatus: jest.fn().mockResolvedValue({ active: true, processing: true }),
  stopAppChatStream: jest.fn().mockResolvedValue({})
}));
jest.mock('../../../client/src/utils/sessionManager', () => ({
  __esModule: true,
  getSessionId: () => 'session-1'
}));

const mockStreams = [];
jest.mock('../../../client/src/shared/utils/openSseStream', () => {
  const actual = jest.requireActual('../../../client/src/shared/utils/openSseStream');
  return {
    __esModule: true,
    ...actual,
    // Never answers on its own; resolves once aborted, as a fetch does.
    openSseStream: jest.fn(
      (url, opts) =>
        new Promise(resolve => {
          mockStreams.push({ url, opts });
          if (opts.signal.aborted) return resolve();
          opts.signal.addEventListener('abort', () => resolve(), { once: true });
          return undefined;
        })
    )
  };
});

const useEventSource = require('../../../client/src/shared/hooks/useEventSource').default;

beforeEach(() => {
  mockStreams.length = 0;
});

test('a GET let go of for a new turn leaves the POST its accept timeout', async () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() =>
      useEventSource({ appId: 'app', chatId: 'chat-1', onEvent: () => {} })
    );
    act(() => {
      void result.current.initEventSource('/api/chats/chat-1/stream');
    });
    // The GET is open (connected), then the person sends the next turn.
    act(() => {
      mockStreams[0].opts.onOpen?.();
    });
    const onLost = jest.fn();
    act(() => {
      void result.current.startTurn('/api/chat', { message: 'next' }, { onLost });
    });
    expect(mockStreams[0].opts.signal.aborted).toBe(true);
    // The GET unwinds (its `finally`).
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // The POST never gets its headers: it is found lost once its accept timeout runs.
    await act(async () => {
      jest.advanceTimersByTime(300000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockStreams[1].opts.signal.aborted).toBe(true);
    expect(onLost).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
