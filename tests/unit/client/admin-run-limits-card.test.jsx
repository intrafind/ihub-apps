// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Usage Reports → Limits & quotas → Run limits (`RunLimitsCard`): the
 * limits of `platform.runs` this version enforces, from `/api/admin/run-limits`.
 *
 * Each field shows the saved value (empty when unset) with the default as its
 * placeholder and the range under it; a save sends only what changed, nested
 * as in `platform.runs`, and `null` for a field that was emptied, so the
 * default applies again. The save bar of the page saves it (covered in
 * `admin-embedded-cards-save-bar.test.jsx`).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import RunLimitsCard, {
  runLimitsRequest
} from '../../../client/src/features/admin/components/RunLimitsCard';
import {
  SaveSectionsBar,
  SaveSectionsProvider
} from '../../../client/src/features/admin/components/SaveSections';
import { makeAdminApiCall } from '../../../client/src/api/adminApi';

const mockI18n = {
  t: (key, fallback, values) =>
    typeof fallback === 'string'
      ? fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''))
      : key,
  i18n: { language: 'en' }
};
jest.mock('react-i18next', () => ({ useTranslation: () => mockI18n }));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span aria-hidden="true" />
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn(),
  getAdminApiErrorMessage: err => `API error: ${err?.message}`
}));

const limit = (key, values) => ({
  key,
  scope: 'run',
  groupOverride: true,
  saved: null,
  ...values
});

const LIMITS = [
  limit('interactive.maxWallClockMinutes', { default: 60, min: 1, max: 120, effective: 60 }),
  limit('interactive.maxToolRounds', { default: 50, min: 1, max: 200, effective: 50 }),
  limit('unattended.maxConcurrent', {
    default: 4,
    min: 1,
    max: 100,
    scope: 'installation',
    groupOverride: false,
    saved: 6,
    effective: 6
  }),
  limit('unattended.maxConcurrentPerUser', { default: 1, min: 1, max: 100, effective: 1 }),
  limit('unattended.maxWallClockMinutes', { default: 30, min: 1, max: 30, effective: 30 })
];

function renderCard() {
  return render(
    <MemoryRouter>
      <SaveSectionsProvider>
        <RunLimitsCard />
        <SaveSectionsBar />
      </SaveSectionsProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  makeAdminApiCall.mockResolvedValue({ data: { limits: LIMITS } });
});

describe('RunLimitsCard', () => {
  it('shows each limit with its saved value, its default and its range', async () => {
    renderCard();
    const time = await screen.findByLabelText('Time limit of an answer (minutes)');
    expect(makeAdminApiCall).toHaveBeenCalledWith('/admin/run-limits');
    expect(time).toHaveValue(null);
    expect(time).toHaveAttribute('placeholder', '60');
    expect(time).toHaveAttribute('min', '1');
    expect(time).toHaveAttribute('max', '120');
    expect(time).toHaveAccessibleDescription('1 to 120, default 60');
    expect(screen.getByLabelText('Runs at the same time')).toHaveValue(6);
    expect(screen.getByLabelText('Longest run (minutes)')).toHaveAttribute('max', '30');
    expect(screen.getByRole('group', { name: 'Answers people wait for' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Scheduled tasks' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All run limits' })).toHaveAttribute(
      'href',
      '/admin/docs/usage-limits.md#all-run-limits'
    );
  });

  it('saves only what changed, nested, and null for an emptied field', async () => {
    renderCard();
    fireEvent.change(await screen.findByLabelText('Runs at the same time per user'), {
      target: { value: '2' }
    });
    fireEvent.change(screen.getByLabelText('Runs at the same time'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Time limit of an answer (minutes)'), {
      target: { value: '45' }
    });
    makeAdminApiCall.mockResolvedValueOnce({ data: { limits: LIMITS } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    });

    const patch = makeAdminApiCall.mock.calls.find(call => call[1]?.method === 'PATCH');
    expect(patch).toEqual([
      '/admin/run-limits',
      {
        method: 'PATCH',
        body: {
          interactive: { maxWallClockMinutes: 45 },
          unattended: { maxConcurrentPerUser: 2, maxConcurrent: null }
        }
      }
    ]);
    expect(await screen.findByTestId('run-limits-saved')).toHaveTextContent('Run limits saved');
  });

  it('offers no form when the limits could not be loaded', async () => {
    makeAdminApiCall.mockReset();
    makeAdminApiCall.mockRejectedValue(new Error('offline'));
    renderCard();
    expect(await screen.findByTestId('run-limits-card')).toBeInTheDocument();
    await act(async () => {});
    expect(screen.queryByLabelText('Runs at the same time')).toBeNull();
  });
});

describe('runLimitsRequest', () => {
  it('is empty when nothing changed, whitespace included', () => {
    const form = {
      'interactive.maxWallClockMinutes': ' ',
      'unattended.maxConcurrent': '6'
    };
    expect(runLimitsRequest(LIMITS, form)).toEqual({});
  });
});
