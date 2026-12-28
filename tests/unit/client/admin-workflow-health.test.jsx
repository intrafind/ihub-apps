// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { WorkflowHealthCell } from '../../../client/src/features/admin/pages/AdminWorkflowsPage';
import WorkflowUsePanel from '../../../client/src/features/admin/components/WorkflowUsePanel';

/**
 * Admin → Workflows, the "Last 30 days" column: runs, how many failed and their share, the median
 * duration and what went wrong last, from `GET /api/admin/workflow-health`, with a link to the
 * workflow's runs on Admin → Runs.
 */

// The triggers panel has its own test (admin-workflow-triggers-panel).
jest.mock('../../../client/src/features/admin/components/WorkflowTriggersPanel', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api/adminApi', () => ({}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { isAdmin: true } })
}));

// `t` reads the real English strings, with the `_one` / `_other` form for a `count`.
const english = require('../../../shared/i18n/en.json');
const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
const t = (key, fallback, values) => {
  const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
  const plural =
    typeof options?.count === 'number'
      ? lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`)
      : undefined;
  const found = plural ?? lookup(key);
  const text = typeof found === 'string' ? found : key;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
};

jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } })
}));
// Jest allows a mock to read names that start with `mock`.
const mockT = (...args) => t(...args);

const renderCell = props =>
  render(
    <MemoryRouter>
      <WorkflowHealthCell t={t} workflow={{ id: 'lease-review' }} {...props} />
    </MemoryRouter>
  );

describe('Admin → Workflows: the health of a workflow', () => {
  test('shows runs, failed with share, median and the last failure, and links to the runs', () => {
    renderCell({
      health: {
        workflowId: 'lease-review',
        runs: 12,
        failed: 3,
        failedShare: 0.25,
        medianDurationSeconds: 185,
        lastFailure: { category: 'tool', at: '2026-12-16T10:00:00.000Z' }
      }
    });
    expect(screen.getByRole('link', { name: '12 runs' })).toHaveAttribute(
      'href',
      '/admin/runs?kind=workflow&workflow=lease-review'
    );
    expect(screen.getByText(/3 failed \(25 %\)/)).toHaveTextContent('median 3 min');
    expect(screen.getByText('Last: A tool or a connected system failed')).toBeInTheDocument();
  });

  test('says "No runs" without runs, and a dash when unknown or for a legacy workflow', () => {
    const { unmount } = renderCell({ health: null });
    expect(screen.getByText('No runs')).toBeInTheDocument();
    unmount();
    const unknown = renderCell({ health: undefined });
    expect(screen.getByText('—')).toBeInTheDocument();
    unknown.unmount();
    renderCell({
      workflow: { id: 'old', legacy: true },
      health: { runs: 1, failed: 0, failedShare: 0, medianDurationSeconds: 1, lastFailure: null }
    });
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});

describe('Admin → Workflows: whether workflows are used', () => {
  const use = {
    workflows: 4,
    people: 23,
    runs: 1180,
    ended: 1150,
    finished: 1081,
    finishedShare: 0.94,
    medianWaitSeconds: 7500
  };
  const figure = name => screen.getByTestId(`workflow-use-${name}`);

  test('shows the four numbers with what each is a part of', () => {
    render(<WorkflowUsePanel use={use} days={30} />);
    expect(screen.getByRole('region', { name: 'Use in the last 30 days' })).toBeInTheDocument();
    expect(figure('workflows')).toHaveTextContent('Workflows that ran41,180 runs');
    expect(figure('people')).toHaveTextContent('People who ran one23without scheduled runs');
    expect(figure('finished')).toHaveTextContent('94%1,081 of 1,150 ended runs');
    expect(figure('wait')).toHaveTextContent('2 h 5 minmedian');
  });

  test('says there is nothing to measure yet instead of 0 %, and nothing without numbers', () => {
    const empty = { workflows: 0, people: 0, runs: 0, ended: 0, finished: 0 };
    const { unmount } = render(
      <WorkflowUsePanel
        use={{ ...empty, finishedShare: null, medianWaitSeconds: null }}
        days={30}
      />
    );
    expect(figure('finished')).toHaveTextContent('—No run has ended yet');
    expect(figure('wait')).toHaveTextContent('—No run waited for a person');
    unmount();
    const { container } = render(<WorkflowUsePanel use={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
