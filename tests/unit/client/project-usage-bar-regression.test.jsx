// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Regression watch for `ProjectUsageBar` after the `pending` segment was added
 * (plan 5.2 S6b PR 1, frontend concept F1). Without `pending` every caller
 * (project page, admin project editor, add dialog) must see the bar it saw on
 * origin/main; with it, the edges (nothing pending, exactly the limit, above
 * it, no limit, a project already full) must read right in words and in both
 * themes. The main cases are in project-usage-bar.test.jsx.
 *
 * UI brief 16 merged the items and storage bars into one meter, "Project
 * limits", that fills to the binding quota: the cases that checked the
 * origin/main classes and the separate "Storage" bar now check the meter and
 * which quota binds.
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

// Icon pulls in runtimeBasePath (import.meta), which jest cannot load; the status line has one.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => require('react').createElement('svg', { 'data-icon': name })
}));

const ProjectUsageBar =
  require('../../../client/src/features/projects/components/ProjectUsageBar').default;

const CONFIG = { limits: { maxFiles: 50, maxProjectBytes: 1000 } };
const project = (items, bytes = 100) => ({
  id: 'prj_1',
  items: [],
  usage: { items, weight: items, bytes }
});

/** The class names of an element, as a sorted list without blanks. */
const classesOf = element => element.className.split(/\s+/).filter(Boolean).sort();

/** The one meter and its segments. */
function itemsBar() {
  const bar = screen.getByRole('meter', { name: 'Project limits' });
  return {
    bar,
    used: bar.querySelector('[data-segment="used"]'),
    pending: bar.querySelector('[data-segment="pending"]')
  };
}

/** The element that shows an amount ("14 of 50 items"). */
const valueOf = text => screen.getByText(text);

describe('ProjectUsageBar regression: without pending', () => {
  test.each([0, -2, Number.NaN, undefined, null])(
    'Given pending=%p, then the markup is the same as without the prop',
    value => {
      const { container: without, unmount } = render(
        <ProjectUsageBar project={project(14)} config={CONFIG} />
      );
      const before = without.innerHTML;
      unmount();
      const { container: withValue } = render(
        <ProjectUsageBar project={project(14)} config={CONFIG} pending={value} />
      );
      expect(withValue.innerHTML).toBe(before);
    }
  );

  test('Given no pending and items further along than storage, then the one meter fills to the items', () => {
    render(<ProjectUsageBar project={project(14)} config={CONFIG} />);
    const { bar, used, pending } = itemsBar();
    expect(pending).toBeNull();
    expect(bar.children).toHaveLength(1);
    // Brief 16: the track is `bg-track` (the same gray-200 / gray-700) and `h-2` (was h-1.5).
    expect(classesOf(bar)).toEqual(
      ['mt-1', 'h-2', 'rounded-full', 'bg-track', 'overflow-hidden', 'flex'].slice().sort()
    );
    // Items 28 %, storage 10 %: items bind.
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-binding', 'items');
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-state', 'ok');
    expect(bar).toHaveAttribute('aria-valuenow', '28');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    // Brief 16: always a value text, items then storage.
    expect(bar).toHaveAttribute('aria-valuetext', '14 of 50 items, 100 B of 1000 B');
    // The solid segment keeps origin/main's classes.
    expect(classesOf(used)).toEqual(['bg-indigo-500', 'h-full']);
    expect(used).toHaveStyle({ width: '28%' });
    // The amounts have no colour of their own while the meter is ok.
    expect(classesOf(valueOf('14 of 50 items'))).toEqual([]);
    expect(classesOf(valueOf('100 B of 1000 B'))).toEqual([]);
    // Brief 16: one meter, no separate storage bar and no status line.
    expect(screen.getAllByRole('meter')).toHaveLength(1);
    expect(screen.getByTestId('project-usage').querySelector('p')).toBeNull();
  });

  test('Given no pending and storage further along than items, then the one meter fills to the storage', () => {
    render(<ProjectUsageBar project={project(14, 700)} config={CONFIG} />);
    const { bar, used } = itemsBar();
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-binding', 'bytes');
    expect(bar).toHaveAttribute('aria-valuenow', '70');
    expect(used).toHaveStyle({ width: '70%' });
    expect(classesOf(used)).toEqual(['bg-indigo-500', 'h-full']);
    expect(bar).toHaveAttribute('aria-valuetext', '14 of 50 items, 700 B of 1000 B');
  });

  test('Given a project at its limit and nothing pending, then the status line says so in red and nothing about "over the limit"', () => {
    render(<ProjectUsageBar project={project(50)} config={CONFIG} />);
    // Brief 16: the red moved from the amount to the status line; the amount is set stronger.
    const text = valueOf('50 of 50 items');
    expect(text).toHaveClass('font-medium', 'text-fg-secondary');
    expect(text).not.toHaveClass('text-red-600');
    const status = screen.getByText('Item limit reached').closest('p');
    expect(status).toHaveClass('text-red-600', 'dark:text-red-400');
    expect(status).not.toHaveClass('font-semibold');
    expect(screen.queryByText(/over the limit/)).not.toBeInTheDocument();
    expect(itemsBar().used).toHaveStyle({ width: '100%' });
    expect(itemsBar().pending).toBeNull();
  });

  test('Given no item limit and nothing pending, then the count stands alone and no items bar is drawn', () => {
    render(<ProjectUsageBar project={project(14)} config={{ limits: {} }} />);
    expect(screen.getByTestId('project-usage')).toHaveTextContent('14');
    // Brief 16: no limit at all, so no meter (there was no items bar before either).
    expect(screen.getByTestId('project-usage')).not.toHaveAttribute('data-binding');
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
  });
});

describe('ProjectUsageBar regression: the edges of pending', () => {
  test('Given pending that fills the project exactly, then it is not over the limit, and the segment stays indigo in both themes', () => {
    render(<ProjectUsageBar project={project(0)} config={CONFIG} pending={50} />);
    expect(valueOf('0 + 50 of 50 items')).not.toHaveClass('text-red-600');
    const { bar, used, pending } = itemsBar();
    expect(used).toHaveStyle({ width: '0%' });
    expect(pending).toHaveStyle({ width: '100%' });
    expect(pending).toHaveAttribute('data-over', 'false');
    expect(pending).toHaveClass('text-indigo-600', 'dark:text-indigo-300');
    // No used segment: nothing to separate, so no divider.
    expect(pending).not.toHaveClass('border-l-2');
    // Brief 16: storage and the status ("full" with pending is information, not a warning).
    expect(bar).toHaveAttribute(
      'aria-valuetext',
      '0 added, 50 selected, limit 50, 100 B of 1000 B. No room left after these.'
    );
    expect(screen.getByText('No room left after these').closest('p')).toHaveClass(
      'text-fg-secondary'
    );
  });

  test('Given one more than fits, then the segment is red in both themes and the status line says "over the limit" in bold', () => {
    render(<ProjectUsageBar project={project(14)} config={CONFIG} pending={37} />);
    // Brief 16: the words and the bold red are on the status line, which counts the excess.
    expect(valueOf('14 + 37 of 50 items')).toBeInTheDocument();
    const text = screen.getByText('1 item over the limit').closest('p');
    expect(text).toHaveClass('text-red-600', 'dark:text-red-400', 'font-semibold');
    const { pending } = itemsBar();
    expect(pending).toHaveClass('text-red-600', 'dark:text-red-400');
    expect(pending).toHaveStyle({ width: '72%' });
  });

  test('Given a project already full, when one more is pending, then no segment width is drawn but the text says it is over the limit', () => {
    render(<ProjectUsageBar project={project(50)} config={CONFIG} pending={1} />);
    // Brief 16: amount with unit, the excess on the status line.
    expect(valueOf('50 + 1 of 50 items')).toBeInTheDocument();
    expect(screen.getByText('1 item over the limit')).toBeInTheDocument();
    const { pending, bar } = itemsBar();
    expect(pending).toHaveStyle({ width: '0%' });
    expect(pending).toHaveAttribute('data-over', 'true');
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect(bar).toHaveAttribute(
      'aria-valuetext',
      '50 added, 1 selected, limit 50, 100 B of 1000 B. 1 item over the limit.'
    );
  });

  test('Given pending that makes items bind over storage, then the meter takes the pending segment and the storage keeps its own text', () => {
    // Items 52 % with the pending ones, storage 50 %.
    render(<ProjectUsageBar project={project(14, 500)} config={CONFIG} pending={12} />);
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-binding', 'items');
    const { bar, pending } = itemsBar();
    expect(pending).not.toBeNull();
    expect(bar.querySelectorAll('[data-segment]')).toHaveLength(2);
    expect(valueOf('500 B of 1000 B')).toBeInTheDocument();
  });

  test('Given pending while storage binds, then no pending segment is drawn and only the items text counts them', () => {
    // Items 52 % with the pending ones, storage 90 %.
    render(<ProjectUsageBar project={project(14, 900)} config={CONFIG} pending={12} />);
    expect(screen.getByTestId('project-usage')).toHaveAttribute('data-binding', 'bytes');
    const { bar, pending } = itemsBar();
    expect(pending).toBeNull();
    expect(bar.querySelectorAll('[data-segment]')).toHaveLength(1);
    expect(valueOf('14 + 12 of 50 items')).toBeInTheDocument();
    expect(valueOf('900 B of 1000 B')).toHaveClass('font-medium', 'text-fg-secondary');
    expect(screen.getByText('Nearly full: 100 B storage left')).toBeInTheDocument();
  });

  test('Given a fractional pending count, then it counts whole items', () => {
    render(<ProjectUsageBar project={project(14)} config={CONFIG} pending={2.7} />);
    expect(valueOf('14 + 2 of 50 items')).toBeInTheDocument();
  });

  test('Given the pending segment, then its hatching uses the text colour, so dark mode needs no second pattern', () => {
    render(<ProjectUsageBar project={project(14)} config={CONFIG} pending={12} />);
    const { pending } = itemsBar();
    expect(pending.style.backgroundImage).toContain('repeating-linear-gradient');
    expect(pending.style.backgroundImage.toLowerCase()).toContain('currentcolor');
    // Transparent gaps show the track; no color-mix(), which older browsers drop.
    expect(pending.style.backgroundImage).toContain('transparent');
    expect(pending.style.backgroundImage).not.toContain('color-mix');
  });
});
