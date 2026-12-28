// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, render, screen, waitFor } from '@testing-library/react';

/**
 * What waits for the person and what runs is one store, shared by the bell, its panel and the
 * Notifications page. An account that signs in without a page load never sees the previous one's.
 */

const mockApi = { fetchMyActivity: jest.fn() };
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchMyActivity: (...args) => mockApi.fetchMyActivity(...args)
}));
const mockViewer = { isAuthenticated: true, isLoading: false, user: { id: 'u1', name: 'Ada' } };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => mockViewer
}));

const {
  refreshMyActivity,
  resetMyActivityStore,
  useMyActivity
} = require('../../../client/src/features/activity/hooks/useMyActivity');

beforeEach(() => {
  resetMyActivityStore();
  mockViewer.user = { id: 'u1', name: 'Ada' };
  mockApi.fetchMyActivity.mockReset();
});

afterEach(() => resetMyActivityStore());

describe('the shared activity store', () => {
  function Probe() {
    const { items, counts } = useMyActivity();
    return (
      <span data-testid="store">
        {JSON.stringify({ runs: items.map(item => item.runId), counts })}
      </span>
    );
  }
  const read = () => JSON.parse(screen.getByTestId('store').textContent);
  const rowsOf = (...runIds) => ({
    items: runIds.map(runId => ({ runId, section: 'running' })),
    nextCursor: null,
    counts: { needsYou: 0, running: runIds.length }
  });

  test('a failed request leaves no number, never a stale one', async () => {
    mockApi.fetchMyActivity
      .mockResolvedValueOnce(rowsOf('run-1'))
      .mockRejectedValueOnce(new Error('offline'));
    render(<Probe />);
    await waitFor(() => expect(read().runs).toEqual(['run-1']));
    await act(async () => {
      await refreshMyActivity();
    });
    expect(read()).toEqual({ runs: [], counts: null });
  });

  test('never shows the next account what the previous one had', async () => {
    let resolveSecond;
    mockApi.fetchMyActivity
      .mockResolvedValueOnce(rowsOf('run-of-u1'))
      .mockImplementationOnce(() => new Promise(resolve => (resolveSecond = resolve)));
    const { rerender } = render(<Probe />);
    await waitFor(() => expect(read().runs).toEqual(['run-of-u1']));

    // Another account signs in in the same page.
    mockViewer.user = { id: 'u2', name: 'Bea' };
    rerender(<Probe />);
    expect(read()).toEqual({ runs: [], counts: null });
    await waitFor(() => expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(2));
    await act(async () => resolveSecond(rowsOf('run-of-u2')));
    expect(read().runs).toEqual(['run-of-u2']);
  });

  test('drops an answer asked for the previous account that lands after the switch', async () => {
    let resolveFirst;
    mockApi.fetchMyActivity
      .mockImplementationOnce(() => new Promise(resolve => (resolveFirst = resolve)))
      .mockImplementation(() => new Promise(() => {}));
    const { rerender } = render(<Probe />);
    await waitFor(() => expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(1));

    mockViewer.user = { id: 'u2', name: 'Bea' };
    rerender(<Probe />);
    await act(async () => resolveFirst(rowsOf('run-of-u1')));
    expect(read()).toEqual({ runs: [], counts: null });
  });
});
