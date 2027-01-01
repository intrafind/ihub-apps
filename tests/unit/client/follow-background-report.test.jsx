// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { act, renderHook } from '@testing-library/react';
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) })
}));

import useFollowBackgroundReport from '../../../client/src/features/chat/hooks/useFollowBackgroundReport';

const flush = async ms => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

describe('the answer that a background report starts', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockAnnounce.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  const mount = (rereadStoredChat, first = {}) => {
    const reattachToRun = jest.fn();
    const props = {
      chatId: 'c1',
      working: 2,
      processing: false,
      messages: [{ role: 'assistant', wake: { eventId: 'old' } }],
      rereadStoredChat,
      reattachToRun,
      ...first
    };
    const view = renderHook(current => useFollowBackgroundReport(current), {
      initialProps: props
    });
    return { ...view, props, reattachToRun };
  };

  test('is followed in the open chat once a sub-agent ended', async () => {
    const rereadStoredChat = jest
      .fn()
      .mockResolvedValueOnce({ chat: { status: 'idle' }, messages: [] })
      .mockResolvedValue({ chat: { status: 'running', activeRunId: 'run-9' }, messages: [] });
    const { rerender, props, reattachToRun } = mount(rereadStoredChat);
    await flush(10_000);
    expect(rereadStoredChat).not.toHaveBeenCalled();

    rerender({ ...props, working: 1 });
    await flush(0);
    // The report starts its answer a moment later: the chat is read again.
    expect(rereadStoredChat).toHaveBeenCalledTimes(1);
    expect(reattachToRun).not.toHaveBeenCalled();
    await flush(3000);
    expect(reattachToRun).toHaveBeenCalledTimes(1);
    expect(reattachToRun.mock.calls[0][0]).toBe('run-9');
    // The replay does not say what started the answer: it is said here.
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    expect(mockAnnounce).toHaveBeenCalledWith('The chat continues by itself.');
    // Followed once: the later reads are dropped.
    await flush(10_000);
    expect(rereadStoredChat).toHaveBeenCalledTimes(2);
  });

  test('an answer that is already stored is not followed a second time', async () => {
    const rereadStoredChat = jest.fn().mockResolvedValue({
      chat: { status: 'running', activeRunId: 'run-9' },
      messages: [{ role: 'assistant', runId: 'run-9' }]
    });
    const { rerender, props, reattachToRun } = mount(rereadStoredChat);
    rerender({ ...props, working: 0 });
    await flush(10_000);
    expect(rereadStoredChat).toHaveBeenCalledTimes(3);
    expect(reattachToRun).not.toHaveBeenCalled();
    expect(mockAnnounce).not.toHaveBeenCalled();
  });

  test('an answer that came with the read is announced once', async () => {
    const rereadStoredChat = jest.fn().mockResolvedValue({
      chat: { status: 'idle' },
      messages: [
        { role: 'assistant', wake: { eventId: 'old' } },
        { role: 'assistant', wake: { eventId: 'new' } }
      ]
    });
    const { rerender, props, reattachToRun } = mount(rereadStoredChat);
    rerender({ ...props, working: 1 });
    await flush(10_000);
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    expect(mockAnnounce).toHaveBeenCalledWith('The chat continued by itself.');
    expect(rereadStoredChat).toHaveBeenCalledTimes(1);
    expect(reattachToRun).not.toHaveBeenCalled();
  });

  test('nothing is read while the person’s own answer is written, for more sub-agents, or in another chat', async () => {
    const rereadStoredChat = jest.fn().mockResolvedValue(null);
    const { rerender, props } = mount(rereadStoredChat, { processing: true });
    rerender({ ...props, processing: true, working: 1 });
    await flush(10_000);
    rerender({ ...props, working: 3 });
    await flush(10_000);
    rerender({ ...props, chatId: 'c2', working: 0 });
    await flush(10_000);
    expect(rereadStoredChat).not.toHaveBeenCalled();
  });

  test('the chat is left as it is while a card waits for the person', async () => {
    const rereadStoredChat = jest
      .fn()
      .mockResolvedValue({ chat: { status: 'running', activeRunId: 'run-9' }, messages: [] });
    const messages = [{ role: 'assistant', awaitingInput: true, toolApproval: {} }];
    const { rerender, props, reattachToRun } = mount(rereadStoredChat, { messages });
    rerender({ ...props, working: 1 });
    await flush(10_000);
    expect(rereadStoredChat).not.toHaveBeenCalled();
    expect(reattachToRun).not.toHaveBeenCalled();
  });

  test('a report that comes while the person’s own answer is written is followed after it', async () => {
    const rereadStoredChat = jest
      .fn()
      .mockResolvedValue({ chat: { status: 'running', activeRunId: 'run-9' }, messages: [] });
    const { rerender, props, reattachToRun } = mount(rereadStoredChat, { processing: true });
    rerender({ ...props, processing: true, working: 1 });
    await flush(60_000);
    expect(rereadStoredChat).not.toHaveBeenCalled();
    rerender({ ...props, processing: false, working: 1 });
    await flush(0);
    expect(reattachToRun).toHaveBeenCalledTimes(1);
  });

  test('a card that was answered lets the chat be read again', async () => {
    const rereadStoredChat = jest
      .fn()
      .mockResolvedValue({ chat: { status: 'idle' }, messages: [] });
    const messages = [{ role: 'assistant', awaitingInput: true }];
    const { rerender, props } = mount(rereadStoredChat, { messages });
    rerender({ ...props, working: 1 });
    await flush(10_000);
    expect(rereadStoredChat).not.toHaveBeenCalled();
    rerender({ ...props, working: 1, messages: [{ role: 'assistant' }] });
    await flush(10_000);
    expect(rereadStoredChat).toHaveBeenCalledTimes(3);
  });
});
