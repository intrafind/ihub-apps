// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Keyboard edge cases of the result listbox (frontend.md 1.8, 1.9) that
 * `ifinder-browser-listbox.test.jsx` does not reach: an empty list, a list of
 * one, the last page, the ends of the list for PageUp/PageDown and Shift+↑/↓,
 * a focus request that a new result list overtakes, and keys that must do
 * nothing.
 *
 * The list is `IFinderResultList` with jest.fn callbacks; `hits`, `hasMore`
 * and `generation` are props, so each test sets the state it needs.
 *
 * PageDown while a page is loading is a known gap: see
 * `ifinder-browser-defects.test.jsx` (D1–D3).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';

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

const PAGE1 = normalizeSearchPage(loadFixture('search-page1'));
const PAGE2 = normalizeSearchPage(loadFixture('search-page2'));

const ALL_KEYS = [
  { key: 'ArrowDown' },
  { key: 'ArrowUp' },
  { key: 'ArrowDown', shiftKey: true },
  { key: 'ArrowUp', shiftKey: true },
  { key: 'Home' },
  { key: 'End' },
  { key: 'PageUp' },
  { key: 'PageDown' },
  { key: ' ' },
  { key: 'Enter' },
  { key: 'a', ctrlKey: true },
  { key: 'a', metaKey: true }
];

function callbacks(overrides = {}) {
  return {
    onToggle: jest.fn(),
    onExtend: jest.fn(),
    onSelectPage: jest.fn(),
    onPreview: jest.fn(),
    onLoadMore: jest.fn(() => false),
    ...overrides
  };
}

function listProps(hits, cb, props = {}) {
  return {
    hits,
    total: props.total ?? hits.length,
    hasMore: false,
    truncated: false,
    status: 'ready',
    generation: 1,
    labelledBy: 'heading',
    isSelected: () => false,
    disabledReasonOf: () => null,
    onToggle: cb.onToggle,
    onExtend: cb.onExtend,
    onSelectPage: cb.onSelectPage,
    onPreview: cb.onPreview,
    onLoadMore: cb.onLoadMore,
    previewedIndex: null,
    ...props
  };
}

function renderList(hits, cb = callbacks(), props = {}) {
  const view = render(<IFinderResultList {...listProps(hits, cb, props)} />);
  return { ...view, cb, rerenderList: next => view.rerender(<IFinderResultList {...next} />) };
}

const listbox = () => screen.getByRole('listbox');
const options = () => screen.queryAllByRole('option');
const focusedIndex = () => options().indexOf(document.activeElement);
const press = init => fireEvent.keyDown(listbox(), init);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('an empty list', () => {
  test('Given no hits, then the listbox has no option and no Tab stop, and the footer is not shown', () => {
    renderList([]);
    expect(options()).toHaveLength(0);
    expect(listbox().getAttribute('tabindex')).toBe('-1');
    expect(screen.queryByText(/Showing/)).toBeNull();
  });

  test.each(ALL_KEYS)(
    'Given no hits, when %o is pressed on the list, then no callback runs and nothing throws',
    init => {
      const { cb } = renderList([]);
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
      expect(() => act(() => listbox().dispatchEvent(event))).not.toThrow();
      expect(cb.onToggle).not.toHaveBeenCalled();
      expect(cb.onExtend).not.toHaveBeenCalled();
      expect(cb.onSelectPage).not.toHaveBeenCalled();
      expect(cb.onPreview).not.toHaveBeenCalled();
      expect(cb.onLoadMore).not.toHaveBeenCalled();
      // The page may still scroll: nothing in an empty list consumes the key.
      expect(event.defaultPrevented).toBe(false);
    }
  );
});

describe('a list of one', () => {
  test('Given one hit with focus, when ↓, ↑, Home, End and PageUp are pressed, then focus stays on it and nothing else happens', () => {
    const { cb } = renderList(PAGE1.items.slice(0, 1));
    act(() => options()[0].focus());
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp']) {
      press({ key });
      expect(focusedIndex()).toBe(0);
    }
    expect(options()[0].getAttribute('tabindex')).toBe('0');
    expect(cb.onLoadMore).not.toHaveBeenCalled();
  });

  test('Given one hit, when Shift+↓ and Shift+↑ are pressed, then the selection is not extended (there is no other row)', () => {
    const { cb } = renderList(PAGE1.items.slice(0, 1));
    act(() => options()[0].focus());
    press({ key: 'ArrowDown', shiftKey: true });
    press({ key: 'ArrowUp', shiftKey: true });
    expect(cb.onExtend).not.toHaveBeenCalled();
  });

  test('Given one hit, when Space, Enter and Ctrl+A are pressed, then it is toggled, previewed and the page selected', () => {
    const { cb } = renderList(PAGE1.items.slice(0, 1));
    act(() => options()[0].focus());
    press({ key: ' ' });
    press({ key: 'Enter' });
    press({ key: 'a', ctrlKey: true });
    expect(cb.onToggle).toHaveBeenCalledWith(0, { shift: false });
    expect(cb.onPreview).toHaveBeenCalledWith(0);
    expect(cb.onSelectPage).toHaveBeenCalledTimes(1);
  });

  test('Given one hit and more to come, when PageDown is pressed, then the next page is asked for and its first row gets focus', () => {
    const cb = callbacks({ onLoadMore: jest.fn(() => true) });
    const one = PAGE1.items.slice(0, 1);
    const { rerenderList } = renderList(one, cb, { hasMore: true, total: 143 });
    act(() => options()[0].focus());
    press({ key: 'PageDown' });
    expect(cb.onLoadMore).toHaveBeenCalledTimes(1);

    act(() =>
      rerenderList(
        listProps([...one, ...PAGE2.items.slice(0, 3)], cb, { hasMore: true, total: 143 })
      )
    );
    expect(focusedIndex()).toBe(1);
  });
});

describe('the ends of the list', () => {
  test('Given the last page (nothing more to load), when PageDown is pressed on the last row, then focus stays there and no row is focused later', () => {
    const cb = callbacks({ onLoadMore: jest.fn(() => false) });
    const hits = PAGE1.items;
    const { rerenderList } = renderList(hits, cb, { total: 20 });
    act(() => options()[19].focus());
    press({ key: 'PageDown' });
    expect(cb.onLoadMore).toHaveBeenCalledTimes(1);
    expect(focusedIndex()).toBe(19);

    // Rows arriving later (another search adding rows) are not focused.
    act(() => rerenderList(listProps([...hits, ...PAGE2.items.slice(0, 2)], cb, { total: 22 })));
    expect(focusedIndex()).toBe(19);
  });

  test('Given focus on row 3, when PageUp is pressed, then focus goes to row 1 (not before it)', () => {
    renderList(PAGE1.items);
    act(() => options()[2].focus());
    press({ key: 'PageUp' });
    expect(focusedIndex()).toBe(0);
  });

  test('Given focus on row 15 of 20, when PageDown is pressed, then focus goes to row 20 and no page is loaded', () => {
    const cb = callbacks({ onLoadMore: jest.fn(() => true) });
    renderList(PAGE1.items, cb, { hasMore: true, total: 143 });
    act(() => options()[14].focus());
    press({ key: 'PageDown' });
    expect(focusedIndex()).toBe(19);
    expect(cb.onLoadMore).not.toHaveBeenCalled();
  });

  test('Given focus on row 1, when Shift+↑ is pressed, then nothing is extended', () => {
    const { cb } = renderList(PAGE1.items);
    act(() => options()[0].focus());
    press({ key: 'ArrowUp', shiftKey: true });
    expect(cb.onExtend).not.toHaveBeenCalled();
    expect(focusedIndex()).toBe(0);
  });

  test('Given focus on row 20 of 20, when Shift+↓ is pressed, then nothing is extended and focus stays', () => {
    const { cb } = renderList(PAGE1.items);
    act(() => options()[19].focus());
    press({ key: 'ArrowDown', shiftKey: true });
    expect(cb.onExtend).not.toHaveBeenCalled();
    expect(focusedIndex()).toBe(19);
  });

  test('Given focus on row 1, when ↑ is pressed, then focus stays on row 1', () => {
    renderList(PAGE1.items);
    act(() => options()[0].focus());
    press({ key: 'ArrowUp' });
    expect(focusedIndex()).toBe(0);
  });
});

describe('focus requests and new result lists', () => {
  test('Given PageDown on the last row asked for the next page, when a new first page arrives instead and later its own page 2, then the old request does not move focus', () => {
    const cb = callbacks({ onLoadMore: jest.fn(() => true) });
    const { rerenderList } = renderList(PAGE1.items, cb, { hasMore: true, total: 143 });
    act(() => options()[19].focus());
    press({ key: 'PageDown' });

    // A new search (generation 2) replaces the list before page 2 arrives ...
    act(() =>
      rerenderList(listProps(PAGE2.items, cb, { generation: 2, hasMore: true, total: 143 }))
    );
    // ... and its own page 2 is loaded with the button, which sets no focus request here.
    act(() =>
      rerenderList(
        listProps([...PAGE2.items, ...PAGE1.items], cb, {
          generation: 2,
          hasMore: true,
          total: 143
        })
      )
    );
    expect(focusedIndex()).not.toBe(20);
    expect(options().filter(option => option.getAttribute('tabindex') === '0')).toEqual([
      options()[0]
    ]);
  });

  test('Given focus on row 15, when the list shrinks to 5 rows, then the Tab stop is the last row, not a row that is gone', () => {
    const cb = callbacks();
    const { rerenderList } = renderList(PAGE1.items, cb);
    act(() => options()[14].focus());
    act(() => rerenderList(listProps(PAGE1.items.slice(0, 5), cb)));
    expect(options()).toHaveLength(5);
    expect(options().filter(option => option.getAttribute('tabindex') === '0')).toEqual([
      options()[4]
    ]);
  });
});

describe('keys that do nothing', () => {
  test.each([
    [{ key: 'a' }],
    [{ key: 'A', shiftKey: true }],
    [{ key: 'b', ctrlKey: true }],
    [{ key: 'Tab' }],
    [{ key: 'Escape' }],
    [{ key: 'ArrowLeft' }],
    [{ key: 'ArrowRight' }]
  ])('Given focus on row 2, when %o is pressed, then no callback runs and focus stays', init => {
    const { cb } = renderList(PAGE1.items);
    act(() => options()[1].focus());
    press(init);
    expect(focusedIndex()).toBe(1);
    expect(cb.onToggle).not.toHaveBeenCalled();
    expect(cb.onSelectPage).not.toHaveBeenCalled();
    expect(cb.onPreview).not.toHaveBeenCalled();
    expect(cb.onLoadMore).not.toHaveBeenCalled();
  });

  test('Given "Load more" is running, then the button is disabled and a click does not ask again', () => {
    const cb = callbacks({ onLoadMore: jest.fn(() => true) });
    renderList(PAGE1.items, cb, { hasMore: true, total: 143, status: 'loadingMore' });
    const button = screen.getByRole('button', { name: 'Load 20 more' });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(cb.onLoadMore).not.toHaveBeenCalled();
  });

  test('Given 990 of 1000 reachable hits, then the button offers the 10 that are left', () => {
    const hits = Array.from({ length: 990 }, (_, index) => ({
      ...PAGE1.items[1],
      documentId: `doc-${index}`,
      inProject: null
    }));
    renderList(hits, callbacks(), { hasMore: true, total: 5000 });
    expect(screen.getByRole('button', { name: 'Load 10 more' })).toBeTruthy();
  });
});
