// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { WorkflowHealthCell } from '../../../client/src/features/admin/pages/AdminWorkflowsPage';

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
