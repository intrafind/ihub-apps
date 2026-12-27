// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Workflows → "Runs by themselves": every schedule and webhook, whom
 * it runs as and whether it is paused; Pause and Resume change one row.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

const mockFetch = jest.fn();
const mockPause = jest.fn();
const mockResume = jest.fn();
jest.mock('../../../client/src/api/endpoints/workflowTriggers', () => ({
  fetchAdminWorkflowTriggers: (...args) => mockFetch(...args),
  pauseWorkflowTrigger: (...args) => mockPause(...args),
  resumeWorkflowTrigger: (...args) => mockResume(...args)
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const WorkflowTriggersPanel =
  require('../../../client/src/features/admin/components/WorkflowTriggersPanel').default;

const row = overrides => ({
  workflowId: 'report',
  workflowName: { en: 'Weekly report' },
  triggerId: 'nightly',
  kind: 'schedule',
  personal: false,
  owner: { id: 'admin', name: 'Admin' },
  cron: '0 2 * * *',
  timezone: 'UTC',
  enabled: true,
  nextRun: '2026-12-18T02:00:00.000Z',
  paused: null,
  lastFiredAt: null,
  lastOutcome: null,
  ...overrides
});

const settle = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });

beforeEach(() => jest.clearAllMocks());

it('lists the triggers with whom they run as and why one is paused', async () => {
  mockFetch.mockResolvedValue({
    items: [
      row(),
      row({
        workflowId: 'uw_1',
        workflowName: 'Dana’s digest',
        triggerId: 'crm',
        kind: 'webhook',
        personal: true,
        owner: { id: 'u1', name: 'Dana' },
        cron: null,
        timezone: null,
        hasSecret: false,
        paused: { reason: 'owner_inactive' }
      })
    ]
  });
  render(<WorkflowTriggersPanel />);
  await settle();
  expect(screen.getByRole('heading', { name: 'Runs by themselves' })).toBeInTheDocument();
  const table = screen.getByTestId('workflow-triggers-panel');
  expect(within(table).getByText('Weekly report')).toBeInTheDocument();
  expect(within(table).getByText('Personal workflow')).toBeInTheDocument();
  expect(within(table).getByText('No secret: every call is refused')).toBeInTheDocument();
  expect(screen.getByTestId('trigger-row-paused-uw_1/crm')).toHaveTextContent(
    'the person it runs as is inactive'
  );
});

it('pauses and resumes one trigger', async () => {
  mockFetch.mockResolvedValue({ items: [row()] });
  mockPause.mockResolvedValue(row({ paused: { reason: 'admin' }, nextRun: null }));
  mockResume.mockResolvedValue(row());
  render(<WorkflowTriggersPanel />);
  await settle();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  });
  expect(mockPause).toHaveBeenCalledWith('report', 'nightly');
  expect(screen.getByTestId('trigger-row-paused-report/nightly')).toHaveTextContent(
    'Paused by an administrator'
  );

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
  });
  expect(mockResume).toHaveBeenCalledWith('report', 'nightly');
  expect(screen.queryByTestId('trigger-row-paused-report/nightly')).toBeNull();
});

it('says so when no workflow runs by itself', async () => {
  mockFetch.mockResolvedValue({ items: [] });
  render(<WorkflowTriggersPanel />);
  await settle();
  expect(screen.getByText('No workflow runs by itself yet')).toBeInTheDocument();
});

it('names the mailbox of a mail trigger, and why it cannot be read', async () => {
  mockFetch.mockResolvedValue({
    items: [
      row({ kind: 'mail', mailbox: 'support@example.com', mailProblem: 'no_access' }),
      row({ workflowId: 'other', kind: 'mail', mailbox: 'me', mailProblem: null })
    ]
  });
  render(<WorkflowTriggersPanel />);
  await settle();
  expect(screen.getByText('support@example.com')).toBeInTheDocument();
  expect(screen.getByText('Own mailbox')).toBeInTheDocument();
  expect(screen.getAllByText('No access to the mailbox')).toHaveLength(1);
});
