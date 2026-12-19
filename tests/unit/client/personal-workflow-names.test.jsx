// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderHook, waitFor } from '@testing-library/react';
import usePersonalWorkflowNames, {
  resetPersonalWorkflowNames,
  withWorkflowNames
} from '../../../client/src/features/chat/hooks/usePersonalWorkflowNames';
import { fetchUserWorkflows } from '../../../client/src/api/endpoints/userWorkflows';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'en' } })
}));
let mockPersonalWorkflowsOn = true;
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () => ({ isEnabled: () => mockPersonalWorkflowsOn })
}));
jest.mock('../../../client/src/api/endpoints/userWorkflows', () => ({
  fetchUserWorkflows: jest.fn()
}));

const ID = 'uwf_0123456789abcdef01234567';

describe('a mention of a personal workflow in a message', () => {
  beforeEach(() => {
    resetPersonalWorkflowNames();
    fetchUserWorkflows.mockReset();
    mockPersonalWorkflowsOn = true;
  });

  it('shows the name instead of the id, and keeps an id the person cannot see', () => {
    const names = new Map([[ID, 'Notes on my topics']]);
    expect(withWorkflowNames(`@${ID} Rivers`, names)).toBe('@Notes on my topics Rivers');
    expect(withWorkflowNames('@uwf_ffffffffffffffffffffffff Lakes', names)).toBe(
      '@uwf_ffffffffffffffffffffffff Lakes'
    );
    expect(withWorkflowNames('@law-consultation Hi', names)).toBe('@law-consultation Hi');
  });

  it('loads the workflows once, and only for a message that mentions one', async () => {
    fetchUserWorkflows.mockResolvedValue({
      items: [{ id: ID, name: { en: 'Notes on my topics', de: 'Notizen' } }]
    });
    const plain = renderHook(() => usePersonalWorkflowNames('Hello'));
    expect(plain.result.current('Hello')).toBe('Hello');
    expect(fetchUserWorkflows).not.toHaveBeenCalled();

    const text = `@${ID} Rivers`;
    const first = renderHook(() => usePersonalWorkflowNames(text));
    expect(first.result.current(text)).toBe(text);
    await waitFor(() => expect(first.result.current(text)).toBe('@Notes on my topics Rivers'));
    const second = renderHook(() => usePersonalWorkflowNames(text));
    await waitFor(() => expect(second.result.current(text)).toBe('@Notes on my topics Rivers'));
    expect(fetchUserWorkflows).toHaveBeenCalledTimes(1);
  });

  it('keeps the id when the list cannot be loaded', async () => {
    fetchUserWorkflows.mockRejectedValue(new Error('offline'));
    const text = `@${ID} Rivers`;
    const { result } = renderHook(() => usePersonalWorkflowNames(text));
    await waitFor(() => expect(fetchUserWorkflows).toHaveBeenCalled());
    expect(result.current(text)).toBe(text);
  });

  it('loads the list once more for a workflow made after it was loaded', async () => {
    const OTHER = 'uwf_ffffffffffffffffffffffff';
    fetchUserWorkflows
      .mockResolvedValueOnce({ items: [{ id: ID, name: { en: 'Notes on my topics' } }] })
      .mockResolvedValue({
        items: [
          { id: ID, name: { en: 'Notes on my topics' } },
          { id: OTHER, name: { en: 'Weekly summary' } }
        ]
      });
    const first = renderHook(() => usePersonalWorkflowNames(`@${ID} Rivers`));
    await waitFor(() =>
      expect(first.result.current(`@${ID} Rivers`)).toBe('@Notes on my topics Rivers')
    );
    const text = `@${OTHER} Lakes`;
    const later = renderHook(() => usePersonalWorkflowNames(text));
    await waitFor(() => expect(later.result.current(text)).toBe('@Weekly summary Lakes'));
    expect(fetchUserWorkflows).toHaveBeenCalledTimes(2);
  });

  it('loads nothing when personal workflows are off', () => {
    mockPersonalWorkflowsOn = false;
    const text = `@${ID} Rivers`;
    const { result } = renderHook(() => usePersonalWorkflowNames(text));
    expect(result.current(text)).toBe(text);
    expect(fetchUserWorkflows).not.toHaveBeenCalled();
  });
});
