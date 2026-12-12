// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Regression watch for `ProjectUsageBar` after the `pending` segment was added
 * (plan 5.2 S6b PR 1, frontend concept F1). Without `pending` every caller
 * (project page, admin project editor, add dialog) must see the bar it saw on
 * origin/main; with it, the edges (nothing pending, exactly the limit, above
 * it, no limit, a project already full) must read right in words and in both
 * themes. The main cases are in project-usage-bar.test.jsx.
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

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

/** The items bar and its segments. */
function itemsBar() {
  const bar = screen.getByRole('progressbar', { name: 'Items' });
  return {
    bar,
    used: bar.querySelector('[data-segment="used"]'),
    pending: bar.querySelector('[data-segment="pending"]')
  };
}

/** The element that shows a bar's value text ("14 of 50"). */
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

  test('Given no pending, then the bars carry the classes, attributes and text of origin/main', () => {
    render(<ProjectUsageBar project={project(14)} config={CONFIG} />);
    const { bar, used, pending } = itemsBar();
    expect(pending).toBeNull();
    expect(bar.children).toHaveLength(1);
    // origin/main's track, plus `flex` (which lays one child out the same).
    expect(classesOf(bar)).toEqual(
      [
        'mt-1',
        'h-1.5',
        'rounded-full',
        'bg-gray-200',
        'dark:bg-gray-700',
        'overflow-hidden',
        'flex'
      ]
        .slice()
        .sort()
    );
    expect(bar).toHaveAttribute('aria-valuenow', '28');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(bar).not.toHaveAttribute('aria-valuetext');
    expect(classesOf(used)).toEqual(['bg-indigo-500', 'h-full']);
    expect(used).toHaveStyle({ width: '28%' });
    // The value text has no colour while below the limit.
    expect(classesOf(valueOf('14 of 50'))).toEqual([]);
    // The storage bar is untouched.
    const storage = screen.getByRole('progressbar', { name: 'Storage' });
    expect(storage.querySelectorAll('[data-segment="pending"]')).toHaveLength(0);
  });

  test('Given a project at its limit and nothing pending, then the text is red as before and says nothing about "over the limit"', () => {
    render(<ProjectUsageBar project={project(50)} config={CONFIG} />);
    const text = valueOf('50 of 50');
    expect(text).toHaveClass('text-red-600', 'dark:text-red-400');
    expect(text).not.toHaveClass('font-semibold');
    expect(screen.queryByText(/over the limit/)).not.toBeInTheDocument();
    expect(itemsBar().used).toHaveStyle({ width: '100%' });
    expect(itemsBar().pending).toBeNull();
  });

  test('Given no item limit and nothing pending, then the count stands alone and no items bar is drawn', () => {
    render(<ProjectUsageBar project={project(14)} config={{ limits: {} }} />);
    expect(screen.getByTestId('project-usage')).toHaveTextContent('14');
    expect(screen.queryByRole('progressbar', { name: 'Items' })).not.toBeInTheDocument();
  });
});

describe('ProjectUsageBar regression: the edges of pending', () => {
  test('Given pending that fills the project exactly, then it is not over the limit, and the segment stays indigo in both themes', () => {
    render(<ProjectUsageBar project={project(0)} config={CONFIG} pending={50} />);
    expect(valueOf('0 + 50 of 50')).not.toHaveClass('text-red-600');
    const { bar, used, pending } = itemsBar();
    expect(used).toHaveStyle({ width: '0%' });
    expect(pending).toHaveStyle({ width: '100%' });
    expect(pending).toHaveAttribute('data-over', 'false');
    expect(pending).toHaveClass('text-indigo-600', 'dark:text-indigo-300');
    // No used segment: nothing to separate, so no divider.
    expect(pending).not.toHaveClass('border-l-2');
    expect(bar).toHaveAttribute('aria-valuetext', '0 added, 50 selected, limit 50');
  });

  test('Given one more than fits, then the segment is red in both themes and the text says "over the limit" in bold', () => {
    render(<ProjectUsageBar project={project(14)} config={CONFIG} pending={37} />);
    const text = valueOf('14 + 37 of 50 (over the limit)');
    expect(text).toHaveClass('text-red-600', 'dark:text-red-400', 'font-semibold');
    const { pending } = itemsBar();
    expect(pending).toHaveClass('text-red-600', 'dark:text-red-400');
    expect(pending).toHaveStyle({ width: '72%' });
  });

  test('Given a project already full, when one more is pending, then no segment width is drawn but the text says it is over the limit', () => {
    render(<ProjectUsageBar project={project(50)} config={CONFIG} pending={1} />);
    expect(valueOf('50 + 1 of 50 (over the limit)')).toBeInTheDocument();
    const { pending, bar } = itemsBar();
    expect(pending).toHaveStyle({ width: '0%' });
    expect(pending).toHaveAttribute('data-over', 'true');
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect(bar).toHaveAttribute('aria-valuetext', '50 added, 1 selected, limit 50 exceeded');
  });

  test('Given pending, then only the items bar takes it; the storage bar keeps one segment and its own text', () => {
    render(<ProjectUsageBar project={project(14, 500)} config={CONFIG} pending={12} />);
    const storage = screen.getByRole('progressbar', { name: 'Storage' });
    expect(storage.querySelectorAll('[data-segment]')).toHaveLength(1);
    expect(storage).not.toHaveAttribute('aria-valuetext');
    expect(valueOf('500 B of 1000 B')).toBeInTheDocument();
  });

  test('Given a fractional pending count, then it counts whole items', () => {
    render(<ProjectUsageBar project={project(14)} config={CONFIG} pending={2.7} />);
    expect(valueOf('14 + 2 of 50')).toBeInTheDocument();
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
