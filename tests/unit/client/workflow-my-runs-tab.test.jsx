// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * My runs: a run that waits for the person is on top and still in its day,
 * where its menu archives or deletes it; an archived waiting run stays hidden
 * while "Show archived" is off; a day of another year names its year; and the
 * list does not clip the menu of its last row.
 */
import '@testing-library/jest-dom';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockExecutions = jest.fn();
const mockActivity = jest.fn();
jest.mock('../../../client/src/features/workflows/hooks', () => ({
  useMyExecutions: (...args) => mockExecutions(...args),
  useWorkflowList: () => ({ workflows: [] })
}));
jest.mock('../../../client/src/features/activity/hooks/useMyActivity', () => ({
  useMyActivity: () => mockActivity()
}));
jest.mock('../../../client/src/features/notifications/hooks/useNotifications', () => ({
  useNotificationsAvailable: () => true
}));
jest.mock('../../../client/src/features/activity/components/ActivityRow', () => ({
  __esModule: true,
  default: ({ row }) => <li data-testid="needs-you-row">{row.runId}</li>
}));
jest.mock('../../../client/src/api/client', () => ({ apiClient: { get: jest.fn() } }));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const MyExecutionsTab =
  require('../../../client/src/features/workflows/pages/MyExecutionsTab').default;

const run = (id, startedAt, status = 'completed') => ({
  executionId: id,
  workflowId: 'tenant-check',
  workflowName: { en: 'Tenant check' },
  status,
  startedAt
});

const lastYear = new Date().getFullYear() - 1;

beforeEach(() => {
  mockExecutions.mockReturnValue({
    executions: [
      run('waiting', new Date().toISOString(), 'paused'),
      run('old', `${lastYear}-12-15T10:00:00.000Z`)
    ],
    loading: false,
    error: null,
    refetch: jest.fn()
  });
  mockActivity.mockReturnValue({
    items: [
      { section: 'needs_you', kind: 'workflow', runId: 'waiting' },
      // Archived: the list below does not show it, so it is not on top either.
      { section: 'needs_you', kind: 'workflow', runId: 'archived-and-waiting' }
    ]
  });
});

const renderTab = () =>
  render(
    <MemoryRouter>
      <MyExecutionsTab />
    </MemoryRouter>
  );

it('puts a waiting run on top and keeps it in its day, with its menu', () => {
  renderTab();
  expect(screen.getAllByTestId('needs-you-row').map(row => row.textContent)).toEqual(['waiting']);
  const days = screen.getAllByTestId('my-runs-day');
  expect(within(days[0]).getAllByTestId('my-run-row')).toHaveLength(1);
  expect(within(days[0]).getByTestId('my-run-menu')).toBeInTheDocument();
});

it('says what a run used, once it is known', () => {
  const usage = { inputTokens: 900, outputTokens: 100, toolCalls: 2 };
  mockExecutions.mockReturnValue({
    executions: [
      { ...run('done', new Date().toISOString()), usage },
      { ...run('new', new Date().toISOString(), 'running'), usage: null }
    ],
    loading: false,
    error: null,
    refetch: jest.fn()
  });
  renderTab();
  expect(screen.getAllByTestId('my-run-usage')).toHaveLength(1);
});

it('names the year of a day in another year, and does not clip the menus', () => {
  renderTab();
  const days = screen.getAllByTestId('my-runs-day');
  expect(within(days[1]).getByRole('heading')).toHaveTextContent(String(lastYear));
  for (const list of screen.getAllByRole('list')) {
    expect(list.className).not.toMatch(/overflow-hidden/);
  }
});
