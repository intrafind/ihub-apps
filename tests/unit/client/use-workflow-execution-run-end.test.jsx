// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, renderHook, waitFor } from '@testing-library/react';
import useWorkflowExecution from '../../../client/src/features/workflows/hooks/useWorkflowExecution';

/**
 * When a run ends, the page asks the server for the final state. The server
 * can still answer with the running state for a moment. That older answer
 * must not replace the end the stream reported, because the stream is closed
 * and nothing would correct it; the page asks again instead.
 */

const mockGet = jest.fn();
jest.mock('../../../client/src/api/client', () => ({
  apiClient: { get: (...args) => mockGet(...args), post: jest.fn() }
}));
jest.mock('../../../client/src/api', () => ({ answerInteraction: jest.fn() }));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({ buildApiUrl: path => path }));
const mockFlags = { isEnabled: () => true };
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => () => mockFlags);

const mockStream = { options: null };
jest.mock('../../../client/src/shared/hooks/useRunStream', () => {
  const { createStreamState } = jest.requireActual('../../../shared/run/runReducer.js');
  const state = createStreamState('wf-1');
  const noop = () => {};
  return options => {
    mockStream.options = options;
    return {
      state,
      connect: noop,
      disconnect: noop,
      reset: noop,
      push: noop,
      connected: false
    };
  };
});

beforeEach(() => {
  jest.useFakeTimers();
  mockGet.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

const running = { data: { executionId: 'wf-1', status: 'running' } };
const completed = { data: { executionId: 'wf-1', status: 'completed' } };

test('asks again while the server still calls an ended run running', async () => {
  mockGet
    .mockResolvedValueOnce(running) // first load
    .mockResolvedValueOnce(running) // after the end: not saved yet
    .mockResolvedValueOnce(completed); // saved

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));
  await waitFor(() => expect(result.current.state?.status).toBe('running'));

  act(() => mockStream.options.onRunEnd({ data: { status: 'completed' } }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(500);
  });
  expect(mockGet).toHaveBeenCalledTimes(2);

  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000);
  });
  expect(mockGet).toHaveBeenCalledTimes(3);
  expect(result.current.state.status).toBe('completed');
});

test('stops asking after a few tries', async () => {
  mockGet.mockResolvedValue(running);

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));
  await waitFor(() => expect(result.current.state?.status).toBe('running'));

  act(() => mockStream.options.onRunEnd({ data: { status: 'completed' } }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(30_000);
  });
  // The first load, the refetch after the end and five tries.
  expect(mockGet).toHaveBeenCalledTimes(7);
});

test('reads a failed run again to name its step, and shows it running once it is resumed', async () => {
  const failed = {
    data: { executionId: 'wf-1', status: 'failed', failure: { step: { id: 'find' } } }
  };
  mockGet
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(running);

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));
  await waitFor(() => expect(result.current.state?.status).toBe('running'));

  act(() => mockStream.options.onRunEnd({ data: { status: 'error' } }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(500);
  });
  expect(result.current.state.failure.step.id).toBe('find');

  await act(async () => {
    await result.current.refetchResumed();
  });
  expect(result.current.state.status).toBe('running');
});
