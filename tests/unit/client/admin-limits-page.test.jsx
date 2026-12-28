// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Platform → Limits & retention (`/admin/limits`): four summary cards show the values in
 * force in words ("90 days", "Keep forever", "1 GB"), never the `0` or `-1` the file holds; Edit
 * opens the category's editor, which sends only the changed fields as one PATCH, writes "none"
 * for Keep forever / No limit, converts sizes to bytes, and refuses a number outside the range
 * before sending. The value helpers are pinned on their own.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  formOfItem,
  formatInForce,
  formatLimit,
  limitsPatch,
  valueOfForm
} from '../../../client/src/features/admin/utils/limitValues';

const mockApi = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: (...args) => mockApi(...args),
  getAdminApiErrorMessage: error => error?.response?.data?.detail || 'error'
}));
jest.mock('../../../client/src/api/usageLimitsAdminApi', () => ({
  fetchUsageLimitSettings: jest.fn(async () => ({
    allModels: {},
    resets: { dailyAt: '00:00', weeklyOn: 'monday', weeklyAt: '00:00', monthlyAt: '00:00' },
    effectiveTimezone: 'UTC'
  })),
  saveUsageLimitSettings: jest.fn()
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/admin/components/UnsavedChangesDialog', () => ({
  __esModule: true,
  default: () => null
}));

const AdminLimitsPage = require('../../../client/src/features/admin/pages/AdminLimitsPage').default;

const GB = 1024 * 1024 * 1024;
const item = (id, category, block, unit, extra = {}) => ({
  id,
  category,
  block,
  unit,
  default: null,
  min: 1,
  max: 36500,
  none: null,
  advanced: false,
  readOnly: false,
  manageAt: null,
  saved: { mode: 'default', value: null },
  effective: { mode: 'set', value: null },
  ...extra
});

const KEPT = item('retention.keptChats', 'retention', 'chats', 'days', {
  default: 90,
  none: 'forever',
  saved: { mode: 'set', value: 90 },
  effective: { mode: 'set', value: 90 }
});
const TEMPORARY = item('retention.temporaryChats', 'retention', 'chats', 'hours', {
  default: 24,
  max: 720,
  effective: { mode: 'set', value: 24 }
});
const ORIGINALS = item('retention.originalFiles', 'retention', 'files', 'days', {
  default: 14,
  none: 'withChat',
  saved: { mode: 'none', value: null },
  effective: { mode: 'none', value: null }
});
const AUDIT = item('retention.auditLog', 'retention', 'records', 'days', {
  advanced: true,
  readOnly: true,
  restartRequired: true,
  effective: { mode: 'set', value: 365 }
});
const PROVENANCE = item('retention.provenance', 'retention', 'records', 'days', {
  advanced: true,
  readOnly: true,
  manageAt: '/admin/eu-ai-act',
  effective: { mode: 'set', value: 365 }
});
// Upgraded install: the workflow cleanup is off, so nothing is deleted whatever the period.
const WORKFLOW = item('retention.workflowRuns', 'retention', 'runs', 'days', {
  default: 30,
  none: 'forever',
  cleanupOff: true,
  cleanupTurnsOn: true,
  effective: { mode: 'none', value: null }
});
const RUN_LOG = item('retention.runLog', 'retention', 'records', 'days', {
  default: 90,
  none: 'forever',
  advanced: true,
  cleanupOff: true,
  cleanupAt: '/admin/chat-history',
  effective: { mode: 'none', value: null }
});
const PER_USER = item('storage.maxUserBytes', 'storage', 'perUser', 'bytes', {
  default: GB,
  max: 1e15,
  none: 'noLimit',
  effective: { mode: 'set', value: GB }
});
const DAY = item('usage.allModels.day', 'usage', 'allModels', 'tokens', {
  min: 0,
  max: 1e12,
  none: 'noLimit',
  saved: { mode: 'none', value: null },
  effective: { mode: 'none', value: null }
});
const ROUNDS = item('runs.interactive.maxToolRounds', 'runs', 'interactive', 'count', {
  default: 50,
  max: 200,
  effective: { mode: 'set', value: 50 }
});

const LIMITS = {
  items: [DAY, PER_USER, KEPT, TEMPORARY, ORIGINALS, WORKFLOW, RUN_LOG, AUDIT, PROVENANCE, ROUNDS],
  groupOverrides: [{ id: 'interns', name: 'Interns', categories: ['storage'] }]
};

const patches = () =>
  mockApi.mock.calls.filter(([url, options]) => url === '/admin/limits' && options?.method);

const renderPage = async () => {
  render(
    <MemoryRouter>
      <AdminLimitsPage />
    </MemoryRouter>
  );
  await screen.findByTestId('limits-card-retention');
};

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.mockImplementation(async (url, options = {}) => {
    if (url === '/admin/limits' && !options.method) return { data: LIMITS };
    if (url === '/admin/limits' && options.method === 'PATCH') return { data: LIMITS };
    return { data: {} };
  });
});

describe('Limits & retention page', () => {
  test('the cards show the values in force in words', async () => {
    await renderPage();
    const retention = within(screen.getByTestId('limits-card-retention'));
    expect(retention.getByText('90 days')).toBeInTheDocument();
    expect(retention.getByText('24 hours')).toBeInTheDocument();
    expect(retention.getByText('As long as the chat')).toBeInTheDocument();
    expect(within(screen.getByTestId('limits-card-storage')).getByText('1 GB')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('limits-card-usage')).getByText('No limit')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Interns' })).toHaveAttribute(
      'href',
      '/admin/groups/interns'
    );
  });

  test('Edit sends only what changed, with "none" for Keep forever', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('limits-edit-retention'));
    const drawer = within(await screen.findByTestId('limits-drawer'));
    expect(drawer.getByTestId('limits-save')).toBeDisabled();

    fireEvent.click(drawer.getAllByLabelText('Keep forever')[0]);
    fireEvent.change(drawer.getByLabelText('Temporary chats'), { target: { value: '4' } });
    await act(async () => {
      fireEvent.click(drawer.getByTestId('limits-save'));
    });

    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0][1].body).toEqual({
      'retention.keptChats': 'none',
      'retention.temporaryChats': 4
    });
    expect(await screen.findByTestId('limits-saved')).toHaveTextContent('Retention saved');
  });

  test('a number outside the range is refused before anything is sent', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('limits-edit-retention'));
    const drawer = within(await screen.findByTestId('limits-drawer'));
    fireEvent.change(drawer.getByLabelText('Temporary chats'), { target: { value: '9999' } });
    fireEvent.click(drawer.getByTestId('limits-save'));
    expect(await drawer.findByText('Enter a number from 1 to 720.')).toBeInTheDocument();
    expect(patches()).toHaveLength(0);
  });

  test('a read-only period links to the page that edits it, or says where it is set', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('limits-edit-retention'));
    const drawer = within(await screen.findByTestId('limits-drawer'));
    expect(drawer.getAllByRole('link', { name: 'Change' })).toHaveLength(1);
    expect(drawer.getByRole('link', { name: 'Change' })).toHaveAttribute(
      'href',
      '/admin/eu-ai-act'
    );
    expect(drawer.getByText(/set in platform\.json, needs a restart/)).toBeInTheDocument();
  });

  test('a period whose cleanup is off says nothing is deleted, and what turns it on', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('limits-edit-retention'));
    const drawer = within(await screen.findByTestId('limits-drawer'));
    // The editor still offers the period itself, not "Keep forever".
    const workflow = within(drawer.getByTestId('limit-retention-workflowRuns'));
    expect(workflow.getByRole('spinbutton')).toHaveValue(30);
    expect(workflow.getByText(/Saving a period turns it on/)).toBeInTheDocument();
    const runLog = within(drawer.getByTestId('limit-retention-runLog'));
    expect(runLog.getByRole('link', { name: 'Turn it on' })).toHaveAttribute(
      'href',
      '/admin/chat-history'
    );
  });

  test('budgets saved but schedule refused: the page shows the budgets, the drawer stays', async () => {
    const usageApi = require('../../../client/src/api/usageLimitsAdminApi');
    usageApi.saveUsageLimitSettings.mockRejectedValueOnce({
      response: { data: { detail: 'Invalid time' } }
    });
    const saved = {
      ...LIMITS,
      items: LIMITS.items.map(entry =>
        entry.id === DAY.id
          ? { ...DAY, saved: { mode: 'set', value: 5000 }, effective: { mode: 'set', value: 5000 } }
          : entry
      )
    };
    mockApi.mockImplementation(async (url, options = {}) => {
      if (url === '/admin/limits' && options.method === 'PATCH') return { data: saved };
      if (url === '/admin/limits') return { data: LIMITS };
      return { data: {} };
    });
    await renderPage();
    fireEvent.click(screen.getByTestId('limits-edit-usage'));
    const drawer = within(await screen.findByTestId('limits-drawer'));
    await drawer.findByLabelText('Daily at');
    fireEvent.click(drawer.getAllByLabelText(/Limit to/)[0]);
    fireEvent.change(drawer.getByLabelText(/Per day/), { target: { value: '5000' } });
    fireEvent.change(drawer.getByLabelText('Daily at'), { target: { value: '06:00' } });
    await act(async () => {
      fireEvent.click(drawer.getByTestId('limits-save'));
    });
    expect(
      await drawer.findByText('Budgets saved. The reset schedule was not: Invalid time')
    ).toBeInTheDocument();
    expect(screen.getByTestId('limits-drawer')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('limits-card-usage')).getByText('5,000 tokens')
    ).toBeInTheDocument();
  });

  test('an empty reset time is refused before anything is sent', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('limits-edit-usage'));
    const drawer = within(await screen.findByTestId('limits-drawer'));
    fireEvent.change(await drawer.findByLabelText('Daily at'), { target: { value: '' } });
    fireEvent.click(drawer.getByTestId('limits-save'));
    expect(await drawer.findByText('Enter a time for every reset.')).toBeInTheDocument();
    expect(patches()).toHaveLength(0);
  });
});

describe('limit values', () => {
  const t = (key, fallback, options = {}) =>
    String(fallback).replace(/\{\{(\w+)\}\}/g, (_m, name) => options[name]);

  test('sizes are shown in GB when whole, sent back in bytes', () => {
    const form = formOfItem(PER_USER);
    expect(form).toMatchObject({ mode: 'set', amount: '1', unit: 'GB' });
    expect(valueOfForm(PER_USER, { ...form, amount: '1.5' })).toEqual({ value: 1.5 * GB });
    expect(valueOfForm(PER_USER, { ...form, unit: 'MB', amount: '500' })).toEqual({
      value: 500 * 1024 * 1024
    });
    expect(valueOfForm(PER_USER, { ...form, mode: 'none' })).toEqual({ value: 'none' });
  });

  test('sub-agents per answer without a number reads as the level, not as "No limit"', () => {
    const perAnswer = { id: 'runs.subAgents.maxPerRun', unit: 'count', none: 'byLevel' };
    expect(formatLimit(perAnswer, { mode: 'none', value: null }, t)).toBe('As the level says');
    expect(formatLimit(perAnswer, { mode: 'set', value: 5 }, t)).toContain('5');
  });

  test('a field without "none" needs a whole number in range', () => {
    expect(valueOfForm(TEMPORARY, { mode: 'set', amount: '' })).toEqual({ error: 'required' });
    expect(valueOfForm(TEMPORARY, { mode: 'set', amount: '1.5' })).toEqual({ error: 'whole' });
    expect(valueOfForm(TEMPORARY, { mode: 'set', amount: '0' })).toEqual({ error: 'range' });
  });

  test('an unchanged field is not sent', () => {
    const initial = { [KEPT.id]: formOfItem(KEPT) };
    expect(limitsPatch([KEPT], { ...initial }, initial)).toEqual({ body: {}, errors: {} });
  });

  test('a period whose cleanup is off reads "Cleanup off"', () => {
    expect(formatInForce(WORKFLOW, t)).toBe('Cleanup off');
    expect(formatInForce(KEPT, t)).toBe('90 days');
  });

  test('special values are words', () => {
    expect(formatLimit(KEPT, { mode: 'none', value: null }, t)).toBe('Keep forever');
    expect(formatLimit(DAY, { mode: 'none', value: null }, t)).toBe('No limit');
    expect(formatLimit(ORIGINALS, { mode: 'none', value: null }, t)).toBe('As long as the chat');
  });
});
