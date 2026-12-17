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
  manageAt: '/admin/audit-log',
  effective: { mode: 'set', value: 365 }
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
  items: [DAY, PER_USER, KEPT, TEMPORARY, ORIGINALS, AUDIT, ROUNDS],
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

  test('a read-only period links to the page that edits it', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('limits-edit-retention'));
    const drawer = within(await screen.findByTestId('limits-drawer'));
    expect(drawer.getByRole('link', { name: 'Change' })).toHaveAttribute(
      'href',
      '/admin/audit-log'
    );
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

  test('a field without "none" needs a whole number in range', () => {
    expect(valueOfForm(TEMPORARY, { mode: 'set', amount: '' })).toEqual({ error: 'required' });
    expect(valueOfForm(TEMPORARY, { mode: 'set', amount: '1.5' })).toEqual({ error: 'whole' });
    expect(valueOfForm(TEMPORARY, { mode: 'set', amount: '0' })).toEqual({ error: 'range' });
  });

  test('an unchanged field is not sent', () => {
    const initial = { [KEPT.id]: formOfItem(KEPT) };
    expect(limitsPatch([KEPT], { ...initial }, initial)).toEqual({ body: {}, errors: {} });
  });

  test('special values are words', () => {
    expect(formatLimit(KEPT, { mode: 'none', value: null }, t)).toBe('Keep forever');
    expect(formatLimit(DAY, { mode: 'none', value: null }, t)).toBe('No limit');
    expect(formatLimit(ORIGINALS, { mode: 'none', value: null }, t)).toBe('As long as the chat');
  });
});
