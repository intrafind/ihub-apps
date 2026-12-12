// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ProjectUsageBar` with a `pending` segment (frontend concept C5 / F1): items
 * that are chosen but not added yet show as a second, hatched segment and in
 * the text ("14 + 12 of 50"). The segment turns red only above the limit, and
 * then the text says "over the limit" too, so the state never rests on colour
 * alone. Without `pending` the bar is unchanged.
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

/** The `t` in use: English by default, German for the German case. */
const mockTranslation = { current: null };
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  mockTranslation.current = enT;
  return {
    useTranslation: () => ({
      t: (...args) => mockTranslation.current(...args),
      i18n: { language: 'en' }
    })
  };
});

const ProjectUsageBar =
  require('../../../client/src/features/projects/components/ProjectUsageBar').default;
const {
  pendingQuotaState,
  quotaSegmentWidths,
  quotaState
} = require('../../../client/src/features/projects/utils/projectView');
const { enT, deT } = require('./helpers/i18nMock');

const PROJECT = { id: 'prj_1', items: [], usage: { items: 14, weight: 14, bytes: 0 } };
const CONFIG = { limits: { maxFiles: 50 } };

/** The items bar (the first progress bar) and its segments. */
function itemsBar() {
  const bar = screen.getByRole('progressbar', { name: 'Items' });
  return {
    bar,
    used: bar.querySelector('[data-segment="used"]'),
    pending: bar.querySelector('[data-segment="pending"]'),
    segments: bar.querySelectorAll('[data-segment]')
  };
}

afterEach(() => {
  mockTranslation.current = enT;
});

describe('ProjectUsageBar pending segment', () => {
  test('Given pending=12, when used 14 of 50, then the bar shows two segments and its text reads "14 + 12 of 50"', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={12} />);
    expect(screen.getByText('14 + 12 of 50')).toBeInTheDocument();
    const { bar, used, pending, segments } = itemsBar();
    expect(segments).toHaveLength(2);
    expect(used).toHaveStyle({ width: '28%' });
    expect(pending).toHaveStyle({ width: '24%' });
    expect(pending).toHaveAttribute('data-over', 'false');
    // Indigo, not red, below the limit (decision of the coordinator,
    // 2026-12-03: stripes in indigo-600 / dark indigo-300 for contrast).
    expect(pending).toHaveClass('text-indigo-600', 'dark:text-indigo-300');
    // A divider separates the two segments.
    expect(pending).toHaveClass('border-l-2', 'border-white', 'dark:border-gray-800');
    expect(pending.className).not.toMatch(/red/);
    expect(bar).toHaveAttribute('aria-valuenow', '28');
    expect(bar).toHaveAttribute('aria-valuetext', '14 added, 12 selected, limit 50');
    expect(screen.getByText('14 + 12 of 50').className).not.toMatch(/red/);
  });

  test('Given more pending than room, then the pending segment is marked as over the limit in text, not only in red', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={38} />);
    const text = screen.getByText('14 + 38 of 50 (over the limit)');
    expect(text).toHaveClass('text-red-600');
    const { bar, pending } = itemsBar();
    expect(pending).toHaveAttribute('data-over', 'true');
    expect(pending).toHaveClass('text-red-600', 'dark:text-red-400');
    // The segment fills the rest of the bar and no more.
    expect(pending).toHaveStyle({ width: '72%' });
    expect(bar).toHaveAttribute('aria-valuetext', '14 added, 38 selected, limit 50 exceeded');
  });

  test('Given exactly the room left, then it is not over the limit', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={36} />);
    expect(screen.getByText('14 + 36 of 50')).toBeInTheDocument();
    expect(itemsBar().pending).toHaveAttribute('data-over', 'false');
  });

  test('Given no pending, then the bar is today’s: one segment, "14 of 50", no value text', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} />);
    expect(screen.getByText('14 of 50')).toBeInTheDocument();
    const { bar, segments } = itemsBar();
    expect(segments).toHaveLength(1);
    expect(bar).not.toHaveAttribute('aria-valuetext');
  });

  test('Given pending and no item limit, then the text reads "14 + 12" and no bar is drawn', () => {
    render(<ProjectUsageBar project={PROJECT} config={{ limits: {} }} pending={12} />);
    expect(screen.getByText('14 + 12')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: 'Items' })).not.toBeInTheDocument();
  });

  test('Given a smart collection, then its documents bar takes the pending segment', () => {
    const collection = { id: 'ifc_contracts', tier: 'ifinder', items: [], usage: { items: 38 } };
    render(
      <ProjectUsageBar
        project={collection}
        config={{ ifinder: { maxDocuments: 200 } }}
        pending={12}
      />
    );
    expect(screen.getByTestId('project-usage')).toHaveTextContent('38 + 12 of 200');
  });

  test('Given the German interface, then the text reads "14 + 12 von 50"', () => {
    mockTranslation.current = deT;
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={12} />);
    expect(screen.getByText('14 + 12 von 50')).toBeInTheDocument();
  });

  test('Given the German interface and more pending than room, then text and value text say the limit is exceeded', () => {
    mockTranslation.current = deT;
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={38} />);
    expect(screen.getByText('14 + 38 von 50 (Limit überschritten)')).toBeInTheDocument();
    // The items bar is the first one (its German label is not "Items").
    expect(screen.getAllByRole('progressbar')[0]).toHaveAttribute(
      'aria-valuetext',
      '14 hinzugefügt, 38 ausgewählt, Limit 50 überschritten'
    );
  });
});

describe('quotaSegmentWidths', () => {
  test('rounds each segment and never lets the two add up to more than 100', () => {
    // 1 of 8 = 12.5 % and 7 pending = 87.5 % would round to 13 + 88.
    const state = quotaState(1, 8);
    expect(quotaSegmentWidths(state, pendingQuotaState(state, 7))).toEqual({
      used: 13,
      pending: 87
    });
    expect(
      quotaSegmentWidths(quotaState(14, 50), pendingQuotaState(quotaState(14, 50), 12))
    ).toEqual({ used: 28, pending: 24 });
    expect(quotaSegmentWidths(quotaState(14, 50))).toEqual({ used: 28, pending: 0 });
    expect(
      quotaSegmentWidths(quotaState(50, 50), pendingQuotaState(quotaState(50, 50), 1))
    ).toEqual({ used: 100, pending: 0 });
  });

  test('Given 1 of 8 with 7 pending, then the drawn segments fill exactly 100 %', () => {
    const project = { id: 'prj_1', items: [], usage: { items: 1, weight: 1, bytes: 0 } };
    render(<ProjectUsageBar project={project} config={{ limits: { maxFiles: 8 } }} pending={7} />);
    const { used, pending } = itemsBar();
    expect(used).toHaveStyle({ width: '13%' });
    expect(pending).toHaveStyle({ width: '87%' });
  });
});

describe('pendingQuotaState', () => {
  test('splits the bar between what is used and what is pending', () => {
    expect(pendingQuotaState(quotaState(14, 50), 12)).toEqual({
      pending: 12,
      total: 26,
      pendingRatio: 0.24,
      over: false
    });
  });

  test('caps the pending share at the room left and flags passing the limit', () => {
    const state = pendingQuotaState(quotaState(14, 50), 38);
    expect(state.over).toBe(true);
    expect(state.pendingRatio).toBeCloseTo(0.72);
    expect(pendingQuotaState(quotaState(50, 50), 1)).toMatchObject({
      pendingRatio: 0,
      over: true
    });
  });

  test('treats anything but a positive number as nothing pending', () => {
    for (const value of [0, -3, NaN, undefined, null, '4']) {
      expect(pendingQuotaState(quotaState(14, 50), value)).toMatchObject({
        pending: 0,
        total: 14,
        over: false
      });
    }
  });

  test('without a limit nothing is over and no share is drawn', () => {
    expect(pendingQuotaState(quotaState(14, null), 99)).toEqual({
      pending: 99,
      total: 113,
      pendingRatio: 0,
      over: false
    });
  });
});
