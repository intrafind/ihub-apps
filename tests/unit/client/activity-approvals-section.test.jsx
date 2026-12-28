// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The approvals queue on the Activity page (AX-B24): the questions a group of
 * the viewer answers are listed with their workflow and answered in place,
 * through the one answer endpoint with the channel `queue`.
 */
import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnnouncerProvider } from '../../../client/src/shared/announce/AnnouncerProvider';

jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    const found = lookup(key);
    const text =
      typeof found === 'string'
        ? found
        : typeof fallback === 'string'
          ? fallback
          : (options?.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const mockApi = {
  fetchPendingInteractions: jest.fn(),
  answerInteraction: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchPendingInteractions: (...args) => mockApi.fetchPendingInteractions(...args),
  answerInteraction: (...args) => mockApi.answerInteraction(...args)
}));

jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useOptionalAuth: () => ({ isAuthenticated: true, user: { id: 'ada' } })
}));

const {
  resetGroupApprovalsStore
} = require('../../../client/src/features/activity/hooks/useGroupApprovals');
const ApprovalsSection =
  require('../../../client/src/features/activity/components/ApprovalsSection').default;

const QUESTION = {
  id: 'int-1',
  runId: 'wf-exec-1',
  kind: 'question',
  origin: 'node',
  status: 'pending',
  createdAt: '2026-12-19T00:00:00.000Z',
  prompt: { title: 'Approve the offer', message: 'Send the offer to ACME?', inputType: 'text' },
  policy: { approverGroups: ['legal'] },
  source: {
    executionId: 'wf-exec-1',
    nodeName: 'Approve the offer',
    workflowStep: { stepId: 'ok' }
  },
  workflow: { id: 'offers', name: { en: 'Offers' } }
};

function renderSection() {
  return render(
    <AnnouncerProvider>
      <ApprovalsSection />
    </AnnouncerProvider>
  );
}

beforeEach(() => {
  resetGroupApprovalsStore();
  mockApi.fetchPendingInteractions.mockReset();
  mockApi.answerInteraction.mockReset();
});

test('shows nothing while nothing waits for the viewer’s groups', async () => {
  mockApi.fetchPendingInteractions.mockResolvedValue({ items: [] });
  renderSection();
  await waitFor(() =>
    expect(mockApi.fetchPendingInteractions).toHaveBeenCalledWith({ role: 'approver' })
  );
  expect(screen.queryByTestId('activity-approvals')).not.toBeInTheDocument();
});

test('lists a question with its workflow and answers it from the queue', async () => {
  mockApi.fetchPendingInteractions
    .mockResolvedValueOnce({ items: [QUESTION] })
    .mockResolvedValue({ items: [] });
  mockApi.answerInteraction.mockResolvedValue({});
  renderSection();

  const section = await screen.findByTestId('activity-approvals');
  expect(within(section).getByText('Waiting for your answer')).toBeInTheDocument();
  expect(within(section).getByText('Workflow: Offers')).toBeInTheDocument();
  expect(within(section).getByText('Send the offer to ACME?')).toBeInTheDocument();
  expect(within(section).getByTestId('checkpoint-approvers')).toHaveTextContent('legal');

  await userEvent.type(within(section).getByRole('textbox'), 'Yes, send it');
  await userEvent.click(within(section).getByRole('button', { name: /submit|send/i }));

  await waitFor(() =>
    expect(mockApi.answerInteraction).toHaveBeenCalledWith(
      'wf-exec-1',
      'int-1',
      { value: 'Yes, send it' },
      { channel: 'queue' }
    )
  );
  await waitFor(() => expect(screen.queryByTestId('activity-approvals')).not.toBeInTheDocument());
});
