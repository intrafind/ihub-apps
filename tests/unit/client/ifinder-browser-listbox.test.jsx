// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The result list as a multi-select listbox (frontend.md 1.8, 1.9):
 * `role=listbox` with `aria-multiselectable`, one Tab stop (roving tabindex),
 * ↑/↓, Shift+↑/↓ extends, Home/End, PageUp/PageDown, Space toggles, Enter
 * previews, Ctrl/Cmd+A selects the page, and PageDown on the last row loads
 * the next page and focuses its first row.
 *
 * A hit already in the project is `aria-disabled`, checked, and says
 * "In project" in words (green, with an icon). A hit beyond the room says
 * "The project takes no more documents". No element carries a document id.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': 'true' })
}));

const IFinderResultList =
  require('../../../client/src/features/ifinder-browser/components/IFinderResultList').default;
const { normalizeSearchPage } = require('../../../client/src/features/ifinder-browser/contract');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');
const { DEFAULT_PAGE_STEP } = require('../../../client/src/features/ifinder-browser/config');

const PAGE1 = normalizeSearchPage(loadFixture('search-page1'));
const PAGE2 = normalizeSearchPage(loadFixture('search-page2'));

/**
 * The list with its callbacks as jest.fns, a selection held as a Set, and
 * page 2 appended by `onLoadMore`.
 */
function Harness({
  initialHits = PAGE1.items,
  callbacks,
  disabledReasonOf = () => null,
  generation = 1
}) {
  const [hits, setHits] = useState(initialHits);
  const [selected, setSelected] = useState(() => new Set());
  return (
    <>
      <h3 id="heading">Results</h3>
      <IFinderResultList
        hits={hits}
        total={143}
        hasMore={hits.length < 40}
        truncated={false}
        status="ready"
        generation={generation}
        labelledBy="heading"
        isSelected={hit => selected.has(hit.documentId)}
        disabledReasonOf={disabledReasonOf}
        onToggle={(index, modifiers) => {
          callbacks.onToggle(index, modifiers);
          setSelected(current => {
            const next = new Set(current);
            const id = hits[index].documentId;
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        }}
        onExtend={callbacks.onExtend}
        onSelectPage={callbacks.onSelectPage}
        onPreview={callbacks.onPreview}
        onLoadMore={() => {
          callbacks.onLoadMore();
          // The next page arrives after the key press.
          setTimeout(() => act(() => setHits(current => [...current, ...PAGE2.items])), 0);
          return true;
        }}
        previewedIndex={null}
      />
    </>
  );
}

function renderList(props = {}) {
  const callbacks = {
    onToggle: jest.fn(),
    onExtend: jest.fn(),
    onSelectPage: jest.fn(),
    onPreview: jest.fn(),
    onLoadMore: jest.fn()
  };
  const view = render(<Harness callbacks={callbacks} {...props} />);
  return { ...view, callbacks };
}

const options = () => screen.getAllByRole('option');
const focusedIndex = () => options().indexOf(document.activeElement);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('listbox semantics', () => {
  test('Given 20 hits, then the list is a multi-select listbox named by the heading, with one Tab stop', () => {
    renderList();
    const listbox = screen.getByRole('listbox');
    expect(listbox.getAttribute('aria-multiselectable')).toBe('true');
    expect(listbox.getAttribute('aria-labelledby')).toBe('heading');
    expect(options()).toHaveLength(20);
    expect(options().filter(option => option.tabIndex === 0)).toHaveLength(1);
    expect(options()[0].tabIndex).toBe(0);
    expect(options()[0].getAttribute('aria-posinset')).toBe('1');
    expect(options()[0].getAttribute('aria-setsize')).toBe('143');
  });

  test('Given a hit, when the list renders, then its option is named from its whole visible content (title, folder, file type, metadata) with no aria-labelledby or aria-describedby', () => {
    renderList();
    const option = options()[1];
    expect(option.getAttribute('aria-labelledby')).toBeNull();
    expect(option.getAttribute('aria-describedby')).toBeNull();
    const hit = PAGE1.items[1];
    const named = screen.getByRole('option', {
      name: new RegExp(`^${hit.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
    });
    expect(named).toBe(option);
    expect(option.textContent).toContain('›');
    // The tile is a picture; the type is said in text.
    const typeText = within(option).getByText((_, node) => node.className === 'sr-only');
    expect(typeText.textContent).toMatch(/^(PDF|DOC|XLS|PPT|Mail|Web|IMG|File)/);
  });

  test('Given any row, then no id, aria attribute or title holds a document id', () => {
    const { container } = renderList();
    const attributes = [...container.querySelectorAll('*')].flatMap(element =>
      [...element.attributes]
        .filter(attribute => /^(id|title|aria-)/.test(attribute.name))
        .map(a => a.value)
    );
    for (const hit of PAGE1.items) {
      for (const value of attributes) expect(value).not.toContain(hit.documentId);
    }
  });

  test('Given a touch screen, then each option is at least 44 px high (pointer-coarse:min-h-11) and has dark mode classes', () => {
    renderList();
    expect(options()[0].className).toContain('pointer-coarse:min-h-11');
    expect(options()[0].className).toMatch(/dark:/);
  });
});

describe('keys', () => {
  test('Given focus on row 1, when ↓ is pressed twice and ↑ once, then row 2 has focus and the only Tab stop', () => {
    renderList();
    act(() => options()[0].focus());
    const listbox = screen.getByRole('listbox');
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    fireEvent.keyDown(listbox, { key: 'ArrowUp' });
    expect(focusedIndex()).toBe(1);
    expect(options()[1].tabIndex).toBe(0);
    expect(options()[0].tabIndex).toBe(-1);
  });

  test('Given focus on a row, when Space is pressed, then that row is toggled and aria-selected follows', () => {
    const { callbacks } = renderList();
    act(() => options()[2].focus());
    fireEvent.keyDown(screen.getByRole('listbox'), { key: ' ' });
    expect(callbacks.onToggle).toHaveBeenCalledWith(2, { shift: false });
    expect(options()[2].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: ' ' });
    expect(options()[2].getAttribute('aria-selected')).toBe('false');
  });

  test('Given focus on row 3, when Shift+↓ is pressed, then the selection extends to row 4 and focus moves there', () => {
    const { callbacks } = renderList();
    act(() => options()[2].focus());
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown', shiftKey: true });
    expect(callbacks.onExtend).toHaveBeenCalledWith(3);
    expect(focusedIndex()).toBe(3);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowUp', shiftKey: true });
    expect(callbacks.onExtend).toHaveBeenLastCalledWith(2);
  });

  test('Given focus inside the list, when Home, End, PageUp and PageDown are pressed, then focus jumps to the first, last and one view away', () => {
    renderList();
    act(() => options()[5].focus());
    const listbox = screen.getByRole('listbox');
    fireEvent.keyDown(listbox, { key: 'End' });
    expect(focusedIndex()).toBe(19);
    fireEvent.keyDown(listbox, { key: 'Home' });
    expect(focusedIndex()).toBe(0);
    fireEvent.keyDown(listbox, { key: 'PageDown' });
    expect(focusedIndex()).toBe(DEFAULT_PAGE_STEP);
    fireEvent.keyDown(listbox, { key: 'PageUp' });
    expect(focusedIndex()).toBe(0);
  });

  test('Given focus on a row, when Enter is pressed, then that row is previewed; Ctrl+A and Cmd+A select the page', () => {
    const { callbacks } = renderList();
    act(() => options()[4].focus());
    const listbox = screen.getByRole('listbox');
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(callbacks.onPreview).toHaveBeenCalledWith(4);
    fireEvent.keyDown(listbox, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(listbox, { key: 'a', metaKey: true });
    expect(callbacks.onSelectPage).toHaveBeenCalledTimes(2);
  });

  test('Given focus on row 20 of 143, when PageDown is pressed, then the next page is asked for and row 21 gets focus once it is there', () => {
    const { callbacks } = renderList();
    act(() => options()[19].focus());
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'PageDown' });
    expect(callbacks.onLoadMore).toHaveBeenCalledTimes(1);
    act(() => jest.runOnlyPendingTimers());
    expect(options()).toHaveLength(40);
    expect(focusedIndex()).toBe(20);
    expect(options()[20].tabIndex).toBe(0);
  });

  test('Given a click on a row, then it toggles with the shift state; a click on the eye previews without toggling', () => {
    const { callbacks } = renderList();
    fireEvent.click(options()[3], { shiftKey: true });
    expect(callbacks.onToggle).toHaveBeenCalledWith(3, { shift: true });
    const eye = options()[6].querySelector('[title="Preview"]');
    fireEvent.click(eye);
    expect(callbacks.onPreview).toHaveBeenCalledWith(6);
    expect(callbacks.onToggle).toHaveBeenCalledTimes(1);
  });

  test('Given a new result list (generation), then the Tab stop goes back to row 1', () => {
    const callbacks = {
      onToggle: jest.fn(),
      onExtend: jest.fn(),
      onSelectPage: jest.fn(),
      onPreview: jest.fn(),
      onLoadMore: jest.fn()
    };
    const { rerender } = render(<Harness callbacks={callbacks} generation={1} />);
    act(() => options()[7].focus());
    expect(options()[7].tabIndex).toBe(0);
    rerender(<Harness callbacks={callbacks} generation={2} />);
    expect(options()[0].tabIndex).toBe(0);
    expect(options()[7].tabIndex).toBe(-1);
  });
});

describe('hits that cannot be chosen', () => {
  test('Given a hit already in the project, then it is aria-disabled, checked, and says "In project" in green with an icon', () => {
    renderList({ disabledReasonOf: hit => (hit.inProject ? 'inProject' : null) });
    expect(PAGE1.items[0].inProject).toBeTruthy();
    const option = options()[0];
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.getAttribute('aria-selected')).toBe('true');
    const badge = within(option).getByText('In project');
    expect(badge.className).toMatch(/text-green-800/);
    expect(badge.className).toMatch(/dark:text-green-200/);
    expect(badge.querySelector('[data-icon="check-circle"]')).not.toBeNull();
    // The reason is part of the option's name, which comes from its content.
    expect(option.textContent).toContain('In project');
    expect(options()[1].getAttribute('aria-disabled')).toBeNull();
  });

  test('Given no room for a hit, then it is aria-disabled, not checked, and says "The project takes no more documents"', () => {
    renderList({ disabledReasonOf: hit => (hit === PAGE1.items[2] ? 'noRoom' : null) });
    const option = options()[2];
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.getAttribute('aria-selected')).toBe('false');
    expect(within(option).getByText('The project takes no more documents')).toBeTruthy();
  });
});

describe('footer', () => {
  test('Given 20 of 143 loaded, then "Showing 1–20 of 143" and "Load 20 more" are shown', () => {
    renderList();
    expect(screen.getByText('Showing 1–20 of 143')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load 20 more' })).toBeTruthy();
  });

  test('Given a new search running over the old hits for longer than 400 ms, then "Searching…" is shown and the list is aria-busy', () => {
    const callbacks = {
      onToggle: jest.fn(),
      onExtend: jest.fn(),
      onSelectPage: jest.fn(),
      onPreview: jest.fn(),
      onLoadMore: jest.fn()
    };
    render(
      <IFinderResultList
        hits={PAGE1.items}
        total={143}
        hasMore={false}
        truncated={false}
        status="loading"
        generation={0}
        labelledBy="x"
        isSelected={() => false}
        disabledReasonOf={() => null}
        previewedIndex={null}
        {...callbacks}
      />
    );
    expect(screen.getByRole('listbox').getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByText('Searching…')).toBeNull();
    act(() => jest.advanceTimersByTime(400));
    expect(screen.getByText('Searching…')).toBeTruthy();
  });
});
