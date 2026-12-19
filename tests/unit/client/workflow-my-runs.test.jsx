// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import RunRow from '../../../client/src/features/workflows/components/RunRow';
import { groupRunsByDay, runLabelOf } from '../../../client/src/features/workflows/utils/runRows';
import { rowTitle } from '../../../client/src/features/activity/activityFormat';

/**
 * My runs: runs grouped by the day they started, each a row that opens the run and names the
 * workflow and the value it was started with, with its label; Download, Archive and Delete in
 * the row's menu.
 */

jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    const found = lookup(key);
    const text = typeof found === 'string' ? found : typeof fallback === 'string' ? fallback : key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const WORKFLOW = {
  id: 'lease-review',
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        files: { type: 'files', label: { en: 'Leases' } },
        tenant: { type: 'text', label: { en: 'Tenant' } }
      }
    }
  ]
};

const run = (fields = {}) => ({
  executionId: 'wf-exec-1',
  workflowId: 'lease-review',
  workflowName: { en: 'Lease review' },
  status: 'completed',
  startedAt: '2026-12-17T09:30:00.000Z',
  inputPreview: { files: '[2 items]', tenant: 'Müller GmbH' },
  ...fields
});

describe('runLabelOf', () => {
  test('takes the first input that holds text, with the label of the workflow', () => {
    expect(runLabelOf(run(), WORKFLOW, 'en')).toEqual({ label: 'Tenant', value: 'Müller GmbH' });
  });

  test('uses the input name without the workflow, and nothing without a value', () => {
    expect(runLabelOf(run(), null, 'en')).toEqual({ label: 'tenant', value: 'Müller GmbH' });
    expect(runLabelOf(run({ inputPreview: { files: '[2 items]' } }), WORKFLOW, 'en')).toBeNull();
    expect(runLabelOf(run({ inputPreview: null }), WORKFLOW, 'en')).toBeNull();
  });
});

describe('groupRunsByDay', () => {
  test('groups by local day, newest first, and names today and yesterday', () => {
    const now = new Date(2026, 11, 17, 15, 0).getTime();
    const at = (day, hour) => new Date(2026, 11, day, hour).toISOString();
    const groups = groupRunsByDay(
      [
        run({ executionId: 'a', startedAt: at(15, 10) }),
        run({ executionId: 'b', startedAt: at(17, 9) }),
        run({ executionId: 'c', startedAt: at(16, 23) }),
        run({ executionId: 'd', startedAt: at(17, 14) }),
        run({ executionId: 'e', startedAt: null })
      ],
      { now }
    );
    expect(groups.map(group => [group.relative, group.runs.map(r => r.executionId)])).toEqual([
      ['today', ['d', 'b']],
      ['yesterday', ['c']],
      [null, ['a']],
      [null, ['e']]
    ]);
    expect(groups[3].day).toBeNull();
  });
});

describe('RunRow', () => {
  const renderRow = (execution, handlers = {}) =>
    render(
      <MemoryRouter>
        <ul>
          <RunRow
            execution={execution}
            workflow={WORKFLOW}
            onDownload={handlers.onDownload || jest.fn()}
            onArchive={handlers.onArchive || jest.fn()}
            onDelete={handlers.onDelete || jest.fn()}
          />
        </ul>
      </MemoryRouter>
    );

  test('the row opens the run and names the workflow and the value it was started with', () => {
    renderRow(run());
    expect(screen.getByRole('link', { name: 'Lease review' })).toHaveAttribute(
      'href',
      '/workflows/runs/wf-exec-1'
    );
    expect(screen.getByText('Tenant: Müller GmbH')).toBeInTheDocument();
  });

  test('without a value it shows when the run started', () => {
    renderRow(run({ inputPreview: null }));
    expect(screen.getByText(/^Started at /)).toBeInTheDocument();
  });

  test('the menu downloads, archives and deletes a run that ended', async () => {
    const u = userEvent.setup();
    const handlers = { onDownload: jest.fn(), onArchive: jest.fn(), onDelete: jest.fn() };
    const execution = run();
    renderRow(execution, handlers);
    await u.click(
      screen.getByRole('button', { name: /More actions for this run of Lease review/ })
    );
    const menu = screen.getByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map(item => item.textContent.trim())
    ).toEqual(['Download the result', 'Archive', 'Delete…']);
    await u.click(within(menu).getByRole('menuitem', { name: 'Archive' }));
    expect(handlers.onArchive).toHaveBeenCalledWith(execution, true);
  });

  test('a running run offers neither Download nor Delete', async () => {
    const u = userEvent.setup();
    renderRow(run({ status: 'running' }));
    await u.click(screen.getByRole('button', { name: /More actions/ }));
    expect(
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map(item => item.textContent.trim())
    ).toEqual(['Archive']);
  });
});

describe('the title of a workflow run on Activity and under Needs you', () => {
  test('is the workflow name in the reader’s language, else the name the server chose', () => {
    const row = {
      kind: 'workflow',
      title: 'Lease review',
      titles: { en: 'Lease review', de: 'Mietvertragsprüfung' }
    };
    expect(rowTitle(key => key, row, 'de')).toBe('Mietvertragsprüfung');
    expect(rowTitle(key => key, row, 'fr')).toBe('Lease review');
    expect(rowTitle(key => key, { kind: 'workflow', title: 'Lease review' })).toBe('Lease review');
  });
});
