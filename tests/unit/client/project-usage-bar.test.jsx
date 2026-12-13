// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ProjectUsageBar` with a `pending` segment (frontend concept C5 / F1): items
 * that are chosen but not added yet show as a second, hatched segment and in
 * the text ("14 + 12 of 50 items"). The segment turns red only above the
 * limit, and then the status line says so in words too ("2 items over the
 * limit"), so the state never rests on colour alone.
 *
 * Since UI brief 16 ("one usage meter") the component draws **one** meter,
 * "Project limits", that fills to the binding quota (`bindingQuota`) and says
 * its state (ok / near / full / over) in a status line with an icon and in
 * its `aria-valuetext`. The cases for `bindingQuota` and for each state, for
 * items and for storage, in English and German, are at the end.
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

// The status line's icon by name; `aria-hidden` is passed through as the component sets it.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name, 'aria-hidden': ariaHidden }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': ariaHidden })
}));

const ProjectUsageBar =
  require('../../../client/src/features/projects/components/ProjectUsageBar').default;
const {
  bindingQuota,
  pendingQuotaState,
  projectUsage,
  quotaSegmentWidths,
  quotaState
} = require('../../../client/src/features/projects/utils/projectView');
const { enT, deT } = require('./helpers/i18nMock');

const PROJECT = { id: 'prj_1', items: [], usage: { items: 14, weight: 14, bytes: 0 } };
const CONFIG = { limits: { maxFiles: 50 } };

/** The one meter ("Project limits") and its segments. */
function itemsBar(name = 'Project limits') {
  const bar = screen.getByRole('meter', { name });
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
  test('Given pending=12, when used 14 of 50, then the bar shows two segments and its text reads "14 + 12 of 50 items"', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={12} />);
    // Brief 16: the items part carries its unit, as the meter's label is "Project limits".
    expect(screen.getByText('14 + 12 of 50 items')).toBeInTheDocument();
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
    // Brief 16: the value is the projected share (used + pending), 26 of 50.
    expect(bar).toHaveAttribute('aria-valuenow', '52');
    // Brief 16: always a value text, with the storage after the items (no storage limit: the amount).
    expect(bar).toHaveAttribute('aria-valuetext', '14 added, 12 selected, limit 50, 0 B');
    expect(screen.getByText('14 + 12 of 50 items').className).not.toMatch(/red/);
  });

  test('Given more pending than room, then the pending segment is marked as over the limit in text, not only in red', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={38} />);
    // Brief 16: "over the limit" moved from the amount to the status line, which counts the excess.
    const text = screen.getByText('14 + 38 of 50 items');
    expect(text).toHaveClass('font-medium', 'text-fg-secondary');
    const status = screen.getByText('2 items over the limit').closest('p');
    expect(status).toHaveClass('text-red-600', 'dark:text-red-400', 'font-semibold');
    const { bar, pending } = itemsBar();
    expect(pending).toHaveAttribute('data-over', 'true');
    expect(pending).toHaveClass('text-red-600', 'dark:text-red-400');
    // The segment fills the rest of the bar and no more.
    expect(pending).toHaveStyle({ width: '72%' });
    // Brief 16: the value text is `pendingValueText` + storage + the status.
    expect(bar).toHaveAttribute(
      'aria-valuetext',
      '14 added, 38 selected, limit 50, 0 B. 2 items over the limit.'
    );
  });

  test('Given exactly the room left, then it is not over the limit', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={36} />);
    expect(screen.getByText('14 + 36 of 50 items')).toBeInTheDocument();
    expect(itemsBar().pending).toHaveAttribute('data-over', 'false');
  });

  test('Given no pending, then the bar has one segment, "14 of 50 items", and a value text with the amounts', () => {
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} />);
    expect(screen.getByText('14 of 50 items')).toBeInTheDocument();
    const { bar, segments } = itemsBar();
    expect(segments).toHaveLength(1);
    // Brief 16: the meter always has a value text (it was a bare percentage before).
    expect(bar).toHaveAttribute('aria-valuetext', '14 of 50 items, 0 B');
  });

  test('Given pending and no item limit, then the text reads "14 + 12" and no bar is drawn', () => {
    render(<ProjectUsageBar project={PROJECT} config={{ limits: {} }} pending={12} />);
    expect(screen.getByText('14 + 12')).toBeInTheDocument();
    // No limit at all: no meter (brief 16), as there was no items bar before.
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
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
    // Brief 16: its one "Documents" quota gets the meter role and no storage.
    expect(itemsBar('Documents').bar).toHaveAttribute(
      'aria-valuetext',
      '38 added, 12 selected, limit 200'
    );
  });

  test('Given the German interface, then the text reads "14 + 12 von 50 Elementen"', () => {
    mockTranslation.current = deT;
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={12} />);
    expect(screen.getByText('14 + 12 von 50 Elementen')).toBeInTheDocument();
    expect(itemsBar('Projektlimits').bar).toBeInTheDocument();
  });

  test('Given the German interface and more pending than room, then text and value text say the limit is exceeded', () => {
    mockTranslation.current = deT;
    render(<ProjectUsageBar project={PROJECT} config={CONFIG} pending={38} />);
    // Brief 16: the amount keeps its unit; the excess is said in the status line.
    expect(screen.getByText('14 + 38 von 50 Elementen')).toBeInTheDocument();
    expect(screen.getByText('2 Elemente über dem Limit')).toBeInTheDocument();
    expect(itemsBar('Projektlimits').bar).toHaveAttribute(
      'aria-valuetext',
      '14 hinzugefügt, 38 ausgewählt, Limit 50, 0 B. 2 Elemente über dem Limit.'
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

// --- UI brief 16: one meter for both limits --------------------------------------------------

const MB = 1024 * 1024;
/** Limits as in the walkthrough: 6 items, 500 MB. */
const LIMITS = { limits: { maxFiles: 6, maxProjectBytes: 500 * MB } };
const projectOf = (weight, bytes = 212) => ({
  id: 'prj_1',
  items: [],
  usage: { items: weight, weight, bytes }
});
const usageOf = (weight, bytes, config = LIMITS) => projectUsage(projectOf(weight, bytes), config);

describe('bindingQuota', () => {
  test('Given items further along than storage, then items bind and take the pending segment', () => {
    const binding = bindingQuota(usageOf(3, 212), 3);
    expect(binding).toMatchObject({ key: 'items', level: 'full', percent: 100, remaining: 0 });
    expect(binding.state).toMatchObject({ used: 3, limit: 6 });
    expect(binding.pending).toMatchObject({ pending: 3, total: 6, over: false });
  });

  test('Given storage further along than items, then bytes bind and no pending segment is drawn', () => {
    const binding = bindingQuota(usageOf(1, 450 * MB), 1);
    expect(binding.key).toBe('bytes');
    expect(binding.state).toMatchObject({ used: 450 * MB, limit: 500 * MB });
    // A linked document weighs 0 bytes: pending only ever adds to items.
    expect(binding.pending).toBeNull();
    expect(binding).toMatchObject({ level: 'near', percent: 90, remaining: 50 * MB, excess: 0 });
  });

  test('Given pending, then only the items ratio grows: 2 of 6 items with 2 pending binds over 60 % storage', () => {
    // Without pending: items 33 % < storage 60 % → bytes. With 2 pending: items 67 % > 60 % → items.
    expect(bindingQuota(usageOf(2, 300 * MB), 0).key).toBe('bytes');
    expect(bindingQuota(usageOf(2, 300 * MB), 2)).toMatchObject({
      key: 'items',
      level: 'ok',
      percent: 66
    });
    // Storage keeps its ratio whatever is pending.
    expect(bindingQuota(usageOf(1, 300 * MB), 0).percent).toBe(60);
    expect(bindingQuota(usageOf(1, 300 * MB), 1).percent).toBe(60);
  });

  test('Given the same ratio for both, then items bind (a tie goes to items)', () => {
    expect(bindingQuota(usageOf(3, 250 * MB), 0)).toMatchObject({ key: 'items', percent: 50 });
    expect(bindingQuota(usageOf(6, 500 * MB), 0)).toMatchObject({ key: 'items', level: 'full' });
  });

  test('Given a quota without a limit, then it is ignored; without any limit nothing binds', () => {
    expect(bindingQuota(usageOf(5, 499 * MB, { limits: { maxFiles: 6 } }), 0).key).toBe('items');
    expect(bindingQuota(usageOf(5, 100, { limits: { maxProjectBytes: 1000 } }), 9)).toMatchObject({
      key: 'bytes',
      pending: null,
      percent: 10
    });
    expect(bindingQuota(usageOf(5, 100, { limits: {} }), 9)).toEqual({
      key: null,
      state: null,
      pending: null,
      level: 'ok',
      percent: 0,
      remaining: 0,
      excess: 0
    });
  });

  test.each([
    // [used, pending, limit, level, percent, remaining, excess]
    [0, 0, 10, 'ok', 0, 10, 0],
    [7, 0, 10, 'ok', 70, 3, 0],
    [7, 1, 10, 'near', 80, 2, 0],
    [9, 0, 10, 'near', 90, 1, 0],
    [199, 0, 200, 'near', 99, 1, 0],
    [10, 0, 10, 'full', 100, 0, 0],
    [4, 6, 10, 'full', 100, 0, 0],
    [9, 3, 10, 'over', 100, 0, 2],
    [12, 0, 10, 'over', 100, 0, 2]
  ])(
    'Given %i used and %i pending of %i items, then the level is %s (%i %%, %i left, %i over)',
    (used, pending, limit, level, percent, remaining, excess) => {
      const usage = { items: quotaState(used, limit), bytes: quotaState(0, null) };
      expect(bindingQuota(usage, pending)).toMatchObject({
        key: 'items',
        level,
        percent,
        remaining,
        excess
      });
    }
  );

  test('treats pending as `pendingQuotaState` does: whole, positive numbers only', () => {
    const usage = usageOf(3, 0);
    for (const value of [0, -2, Number.NaN, undefined, null, '3']) {
      expect(bindingQuota(usage, value)).toMatchObject({ pending: null, percent: 50 });
    }
    expect(bindingQuota(usage, 2.9).pending).toMatchObject({ pending: 2, total: 5 });
  });
});

/** The status line under the meter (a `<p>` with an icon), or `null`. */
const statusLine = () => screen.getByTestId('project-usage').querySelector('p');

describe('ProjectUsageBar: the meter', () => {
  test('Given a project, then there is one meter "Project limits" with the amounts of both limits in one line', () => {
    render(<ProjectUsageBar project={projectOf(3)} config={LIMITS} pending={3} />);
    expect(screen.getAllByRole('meter')).toHaveLength(1);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    const usage = screen.getByTestId('project-usage');
    // Items first, then storage (brief 16 wireframe).
    expect(usage).toHaveTextContent('Project limits3 + 3 of 6 items · 212 B of 500 MB');
    expect(usage).not.toHaveClass('sm:grid-cols-2');
    const { bar } = itemsBar();
    expect(bar).toHaveClass('h-2', 'bg-track', 'rounded-full');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(usage).toHaveAttribute('data-binding', 'items');
  });

  test('Given no live region on the meter, then it does not chatter on every tick', () => {
    render(<ProjectUsageBar project={projectOf(3)} config={LIMITS} pending={3} />);
    const usage = screen.getByTestId('project-usage');
    expect(usage.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  describe.each([
    {
      name: 'items ok',
      weight: 2,
      bytes: 212,
      pending: 1,
      state: 'ok',
      binding: 'items',
      en: {
        status: null,
        valueText: '2 added, 1 selected, limit 6, 212 B of 500 MB'
      },
      de: { status: null, valueText: '2 hinzugefügt, 1 ausgewählt, Limit 6, 212 B von 500 MB' }
    },
    {
      name: 'items near',
      weight: 3,
      bytes: 212,
      pending: 2,
      state: 'near',
      binding: 'items',
      tone: ['text-warning'],
      icon: 'exclamation-triangle',
      en: {
        status: 'Nearly full: 1 item left',
        valueText: '3 added, 2 selected, limit 6, 212 B of 500 MB. Nearly full: 1 item left.'
      },
      de: {
        status: 'Fast voll: noch 1 Element',
        valueText:
          '3 hinzugefügt, 2 ausgewählt, Limit 6, 212 B von 500 MB. Fast voll: noch 1 Element.'
      }
    },
    {
      name: 'items full with pending',
      weight: 3,
      bytes: 212,
      pending: 3,
      state: 'full',
      binding: 'items',
      tone: ['text-fg-secondary'],
      icon: 'information-circle',
      en: {
        status: 'No room left after these',
        valueText: '3 added, 3 selected, limit 6, 212 B of 500 MB. No room left after these.'
      },
      de: {
        status: 'Danach ist kein Platz mehr frei',
        valueText:
          '3 hinzugefügt, 3 ausgewählt, Limit 6, 212 B von 500 MB. Danach ist kein Platz mehr frei.'
      }
    },
    {
      name: 'items full without pending',
      weight: 6,
      bytes: 212,
      pending: undefined,
      state: 'full',
      binding: 'items',
      tone: ['text-red-600', 'dark:text-red-400'],
      icon: 'exclamation-circle',
      en: {
        status: 'Item limit reached',
        valueText: '6 of 6 items, 212 B of 500 MB. Item limit reached.'
      },
      de: {
        status: 'Elementlimit erreicht',
        valueText: '6 von 6 Elementen, 212 B von 500 MB. Elementlimit erreicht.'
      }
    },
    {
      name: 'items over',
      weight: 5,
      bytes: 212,
      pending: 3,
      state: 'over',
      binding: 'items',
      tone: ['text-red-600', 'dark:text-red-400', 'font-semibold'],
      icon: 'x-circle',
      en: {
        status: '2 items over the limit',
        valueText: '5 added, 3 selected, limit 6, 212 B of 500 MB. 2 items over the limit.'
      },
      de: {
        status: '2 Elemente über dem Limit',
        valueText:
          '5 hinzugefügt, 3 ausgewählt, Limit 6, 212 B von 500 MB. 2 Elemente über dem Limit.'
      }
    },
    {
      name: 'storage ok',
      weight: 1,
      bytes: 200 * MB,
      pending: undefined,
      state: 'ok',
      binding: 'bytes',
      en: { status: null, valueText: '1 of 6 items, 200 MB of 500 MB' },
      de: { status: null, valueText: '1 von 6 Elementen, 200 MB von 500 MB' }
    },
    {
      name: 'storage near',
      weight: 1,
      bytes: 460 * MB,
      pending: undefined,
      state: 'near',
      binding: 'bytes',
      tone: ['text-warning'],
      icon: 'exclamation-triangle',
      en: {
        status: 'Nearly full: 40.0 MB storage left',
        valueText: '1 of 6 items, 460 MB of 500 MB. Nearly full: 40.0 MB storage left.'
      },
      de: {
        status: 'Fast voll: noch 40.0 MB Speicher frei',
        valueText: '1 von 6 Elementen, 460 MB von 500 MB. Fast voll: noch 40.0 MB Speicher frei.'
      }
    },
    {
      name: 'storage full',
      weight: 1,
      bytes: 500 * MB,
      pending: undefined,
      state: 'full',
      binding: 'bytes',
      tone: ['text-red-600', 'dark:text-red-400'],
      icon: 'exclamation-circle',
      en: {
        status: 'Storage limit reached',
        valueText: '1 of 6 items, 500 MB of 500 MB. Storage limit reached.'
      },
      de: {
        status: 'Speicherlimit erreicht',
        valueText: '1 von 6 Elementen, 500 MB von 500 MB. Speicherlimit erreicht.'
      }
    },
    {
      name: 'storage over',
      weight: 1,
      bytes: 520 * MB,
      pending: undefined,
      state: 'over',
      binding: 'bytes',
      tone: ['text-red-600', 'dark:text-red-400', 'font-semibold'],
      icon: 'x-circle',
      en: {
        status: 'Storage limit exceeded',
        valueText: '1 of 6 items, 520 MB of 500 MB. Storage limit exceeded.'
      },
      de: {
        status: 'Speicherlimit überschritten',
        valueText: '1 von 6 Elementen, 520 MB von 500 MB. Speicherlimit überschritten.'
      }
    }
  ])('$name', ({ weight, bytes, pending, state, binding, tone, icon, en, de }) => {
    test.each([
      ['en', enT, 'Project limits', en],
      ['de', deT, 'Projektlimits', de]
    ])('in %s: state, status line with icon, and value text', (_, t, name, expected) => {
      mockTranslation.current = t;
      render(
        <ProjectUsageBar project={projectOf(weight, bytes)} config={LIMITS} pending={pending} />
      );
      const usage = screen.getByTestId('project-usage');
      expect(usage).toHaveAttribute('data-state', state);
      expect(usage).toHaveAttribute('data-binding', binding);
      const { bar } = itemsBar(name);
      expect(bar).toHaveAttribute('aria-valuetext', expected.valueText);
      if (expected.status === null) {
        expect(statusLine()).toBeNull();
        return;
      }
      const line = statusLine();
      expect(line).toHaveTextContent(expected.status);
      expect(line).toHaveClass(...tone);
      // An icon and words, never colour alone; the icon is not read out.
      const svg = line.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg).toHaveAttribute('data-icon', icon);
    });
  });

  test('Given a state that is not ok, then the binding amount is set stronger and the other stays tertiary', () => {
    const { unmount } = render(
      <ProjectUsageBar project={projectOf(1, 460 * MB)} config={LIMITS} />
    );
    expect(screen.getByText('460 MB of 500 MB')).toHaveClass('font-medium', 'text-fg-secondary');
    expect(screen.getByText('1 of 6 items').className).toBe('');
    unmount();
    render(<ProjectUsageBar project={projectOf(5)} config={LIMITS} />);
    expect(screen.getByText('5 of 6 items')).toHaveClass('font-medium', 'text-fg-secondary');
    expect(screen.getByText('212 B of 500 MB').className).toBe('');
    // Both inherit the row's tertiary text.
    expect(screen.getByText('212 B of 500 MB').closest('.text-fg-tertiary')).not.toBeNull();
  });

  test('Given storage binds, then pending still updates the items text but draws no hatched segment', () => {
    render(<ProjectUsageBar project={projectOf(1, 460 * MB)} config={LIMITS} pending={2} />);
    expect(screen.getByText('1 + 2 of 6 items')).toBeInTheDocument();
    const { bar, pending, segments } = itemsBar();
    expect(pending).toBeNull();
    expect(segments).toHaveLength(1);
    expect(bar).toHaveAttribute('aria-valuenow', '92');
    expect(bar).toHaveAttribute(
      'aria-valuetext',
      '1 added, 2 selected, limit 6, 460 MB of 500 MB. Nearly full: 40.0 MB storage left.'
    );
  });

  test.each([
    ['en', enT, 'Storage limit reached; linked iFinder documents still fit'],
    ['de', deT, 'Speicherlimit erreicht; verknüpfte iFinder-Dokumente passen noch']
  ])(
    'Given a full storage in the iFinder tab (pending passed), then the status says linked documents still fit (%s)',
    (_, t, expected) => {
      mockTranslation.current = t;
      for (const pending of [0, 2]) {
        const { unmount } = render(
          <ProjectUsageBar project={projectOf(1, 500 * MB)} config={LIMITS} pending={pending} />
        );
        expect(statusLine()).toHaveTextContent(expected);
        expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toMatch(
          new RegExp(`${expected}\\.$`)
        );
        unmount();
      }
    }
  );

  test('Given a full storage outside the iFinder tab (no pending prop), then the status does not mention linked documents', () => {
    render(<ProjectUsageBar project={projectOf(1, 500 * MB)} config={LIMITS} />);
    expect(statusLine()).toHaveTextContent(/^Storage limit reached$/);
  });

  test('Given a full item limit in the iFinder tab, then nothing is said about linked documents (they do not fit)', () => {
    render(<ProjectUsageBar project={projectOf(6, 500 * MB)} config={LIMITS} pending={0} />);
    // A tie: items bind.
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-binding', 'items');
    expect(statusLine()).toHaveTextContent(/^Item limit reached$/);
  });

  test('Given a smart collection, then its one "Documents" quota gets the status line and the meter role, without storage', () => {
    const collection = { id: 'ifc_contracts', tier: 'ifinder', items: [], usage: { items: 198 } };
    render(
      <ProjectUsageBar
        project={collection}
        config={{ ifinder: { maxDocuments: 200 } }}
        pending={2}
      />
    );
    const usage = screen.getByTestId('project-usage');
    expect(usage).toHaveTextContent('198 + 2 of 200');
    expect(usage).not.toHaveTextContent(/storage| B/i);
    expect(statusLine()).toHaveTextContent('No room left after these');
    expect(itemsBar('Documents').bar).toHaveAttribute(
      'aria-valuetext',
      '198 added, 2 selected, limit 200. No room left after these.'
    );
  });
});

/**
 * "Edit search" (UI brief 16 follow-up): saving an edited search replaces
 * its own best N, it does not add to them (D-4). The meter shows the project
 * after the save: the edited search's current weight comes out of "used"
 * (`replaces`) and its new N is pending. An edit that fits is never shown as
 * "Item limit reached"; one that would pass the limit is shown as over.
 */
describe('ProjectUsageBar: an edited search replaces its own weight', () => {
  test('Given 6 of 6 items, one of them the edited search of 3, when it is saved unchanged, then the meter reads "3 + 3 of 6 items" with no error tone', () => {
    render(<ProjectUsageBar project={projectOf(6)} config={LIMITS} pending={3} replaces={3} />);
    expect(screen.getByText('3 + 3 of 6 items')).toBeInTheDocument();
    const usage = screen.getByTestId('project-usage');
    expect(usage).toHaveAttribute('data-state', 'full');
    expect(statusLine()).toHaveTextContent(/^No room left after these$/);
    expect(statusLine()).not.toHaveClass('text-red-600');
    expect(statusLine()).toHaveClass('text-fg-secondary');
    expect(statusLine().querySelector('[data-icon]')).toHaveAttribute(
      'data-icon',
      'information-circle'
    );
    const { pending } = itemsBar();
    expect(pending).toHaveAttribute('data-over', 'false');
    expect(screen.queryByText('Item limit reached')).toBeNull();
  });

  test('Given the same project, when the edited search shrinks to 2, then 1 place stays free and the meter is not full', () => {
    render(<ProjectUsageBar project={projectOf(6)} config={LIMITS} pending={2} replaces={3} />);
    expect(screen.getByText('3 + 2 of 6 items')).toBeInTheDocument();
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-state', 'near');
  });

  test('Given the same project, when the edited search grows to 5, then the meter is over by 2 in words and in red', () => {
    render(<ProjectUsageBar project={projectOf(6)} config={LIMITS} pending={5} replaces={3} />);
    expect(screen.getByText('3 + 5 of 6 items')).toBeInTheDocument();
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-state', 'over');
    expect(statusLine()).toHaveTextContent('2 items over the limit');
    expect(itemsBar().pending).toHaveAttribute('data-over', 'true');
  });

  test('Given no replaced weight, then the same 6 of 6 project reads as full ("Item limit reached")', () => {
    render(<ProjectUsageBar project={projectOf(6)} config={LIMITS} pending={0} />);
    expect(statusLine()).toHaveTextContent(/^Item limit reached$/);
  });

  test('projectUsage takes the replaced weight out of the items, never below 0, and leaves storage alone', () => {
    expect(projectUsage(projectOf(6), LIMITS, { replaces: 3 }).items).toEqual(quotaState(3, 6));
    expect(projectUsage(projectOf(2), LIMITS, { replaces: 5 }).items.used).toBe(0);
    expect(projectUsage(projectOf(6, 400), LIMITS, { replaces: 3 }).bytes.used).toBe(400);
    expect(projectUsage(projectOf(6), LIMITS, { replaces: Number.NaN }).items.used).toBe(6);
    expect(projectUsage(projectOf(6), LIMITS).items.used).toBe(6);
  });
});
