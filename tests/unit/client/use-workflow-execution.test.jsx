// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderHook, waitFor } from '@testing-library/react';
import useWorkflowExecution from '../../../client/src/features/workflows/hooks/useWorkflowExecution';

/**
 * A run's page asks the server for the run's state while the live stream is
 * already open. When the run stops for a question during that request, the
 * request's older answer replaces the question that the stream delivered. The
 * page then shows a paused run without its question, so it asks again.
 */

const mockGet = jest.fn();
jest.mock('../../../client/src/api/client', () => ({
  apiClient: { get: (...args) => mockGet(...args), post: jest.fn() }
}));
jest.mock('../../../client/src/api', () => ({ answerInteraction: jest.fn() }));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({ buildApiUrl: path => path }));
const mockRefreshActivity = jest.fn();
jest.mock('../../../client/src/features/activity/hooks/useMyActivity', () => ({
  refreshShownActivity: () => mockRefreshActivity()
}));
const mockFlags = { isEnabled: () => true };
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => () => mockFlags);

const question = { id: 'cp-1', nodeId: 'ask', question: 'Keep the river?' };

beforeEach(() => {
  mockGet.mockReset();
  mockRefreshActivity.mockReset();
});

test('asks for the state again when the run is paused and its question is missing', async () => {
  mockGet
    .mockResolvedValueOnce({ data: { executionId: 'wf-1', status: 'paused' } })
    .mockResolvedValueOnce({
      data: { executionId: 'wf-1', status: 'paused', pendingCheckpoint: question }
    });

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));

  await waitFor(() => expect(result.current.state?.pendingCheckpoint).toEqual(question));
  expect(mockGet).toHaveBeenCalledTimes(2);
});

test('asks only once per pause when the server knows no question either', async () => {
  mockGet.mockResolvedValue({ data: { executionId: 'wf-1', status: 'paused' } });

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));

  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.loading).toBe(false));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(mockGet).toHaveBeenCalledTimes(2);
});

test('does not ask again for a paused run whose question is known', async () => {
  mockGet.mockResolvedValue({
    data: { executionId: 'wf-1', status: 'paused', pendingCheckpoint: question }
  });

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));

  await waitFor(() => expect(result.current.state?.pendingCheckpoint).toEqual(question));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(mockGet).toHaveBeenCalledTimes(1);
});

test('asks the sidebar’s Activity count again when a question appears', async () => {
  mockGet.mockResolvedValue({
    data: { executionId: 'wf-1', status: 'paused', pendingCheckpoint: question }
  });

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));

  await waitFor(() => expect(result.current.state?.pendingCheckpoint).toEqual(question));
  expect(mockRefreshActivity).toHaveBeenCalledTimes(1);
});

test('leaves the Activity count alone while no question is open', async () => {
  mockGet.mockResolvedValue({ data: { executionId: 'wf-1', status: 'running' } });

  const { result } = renderHook(() => useWorkflowExecution('wf-1'));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(mockRefreshActivity).not.toHaveBeenCalled();
});
