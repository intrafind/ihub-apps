// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DEFAULT_PAGE_STEP } from '../config';

/**
 * Whether a key press is Ctrl/Cmd+A, "select the page".
 *
 * @param {KeyboardEvent} event
 * @returns {boolean}
 */
function isSelectAllKey(event) {
  return (event.key === 'a' || event.key === 'A') && (event.ctrlKey || event.metaKey);
}

/**
 * The keyboard model of the result list (frontend.md 1.8): a multi-select
 * `listbox` with a roving `tabIndex` (one option is the Tab stop; no
 * `aria-activedescendant`).
 *
 * | Key | Effect |
 * | --- | --- |
 * | ↑ / ↓ | previous / next option |
 * | Shift+↑ / Shift+↓ | move and select the option moved to |
 * | Home / End | first / last option |
 * | PageUp / PageDown | move by the rows that fit the list; PageDown on the last row loads more and focuses the first new row |
 * | Space | toggle the option |
 * | Ctrl/Cmd+A | select the page |
 * | Enter | open the preview |
 *
 * Disabled options (already in the project, no room left) stay focusable and
 * announced with `aria-disabled`, as the APG listbox pattern asks; the caller
 * refuses their toggle.
 *
 * With `selectable: false` (editing a saved search, where documents are not
 * picked) the list is browsed only: the arrows, Home/End, PageUp/PageDown and
 * Enter work as above; Shift+↑/↓ only move, Space does nothing (it does not
 * scroll the list away either) and Ctrl/Cmd+A is left to the browser.
 *
 * @param {Object} options
 * @param {number} options.count - Options rendered.
 * @param {number} options.generation - Changes when a new result list replaces the old one:
 *   the active option goes back to the first.
 * @param {(index: number, modifiers: {shift: boolean}) => void} options.onToggle
 * @param {(index: number) => void} options.onExtend - Shift+↑/↓ reached `index`.
 * @param {() => void} options.onSelectAll
 * @param {(index: number) => void} options.onActivate - Enter.
 * @param {() => boolean} options.onLoadMore - PageDown on the last option; `true` when more are coming.
 * @param {import('react').RefObject<HTMLElement>} [options.viewportRef] - The box that scrolls
 *   the options, when it is not the listbox itself (the list scrolls together with the
 *   paging block after it). PageUp/PageDown step by the options that fit its height.
 * @param {boolean} [options.selectable=true] - `false`: the options cannot be chosen
 *   (no toggle, no extend, no select all).
 * @returns {{
 *   activeIndex: number,
 *   listRef: import('react').RefObject<HTMLElement>,
 *   onKeyDown: (event: KeyboardEvent) => void,
 *   registerOption: (index: number, node: HTMLElement|null) => void,
 *   onOptionFocus: (index: number) => void,
 *   focusIndex: (index: number) => void,
 *   focusAfterLoad: (index: number) => void
 * }}
 */
export function useRovingListbox({
  count,
  generation,
  onToggle,
  onExtend,
  onSelectAll,
  onActivate,
  onLoadMore,
  viewportRef,
  selectable = true
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const optionsRef = useRef(new Map());
  const listRef = useRef(null);
  const pendingFocusRef = useRef(null);
  const [seenGeneration, setSeenGeneration] = useState(generation);

  if (seenGeneration !== generation) {
    setSeenGeneration(generation);
    setActiveIndex(0);
  }
  const active = Math.min(activeIndex, Math.max(0, count - 1));

  /**
   * Make `index` the active option and focus it: at once when it is rendered,
   * else as soon as it is. Focusing a rendered option at once matters for a
   * key that cannot move (↑ or Home on row 1): the active index does not
   * change, no render follows, and a request left behind would pull focus
   * back into the list at some later render.
   */
  const focusIndex = useCallback(index => {
    setActiveIndex(index);
    const node = optionsRef.current.get(index);
    if (node) {
      pendingFocusRef.current = null;
      node.focus();
    } else {
      pendingFocusRef.current = index;
    }
  }, []);

  /** Focus `index` as soon as it is rendered (the first row of a page that is still loading). */
  const focusAfterLoad = useCallback(index => {
    pendingFocusRef.current = index;
  }, []);

  // After every render on purpose: the pending row may arrive with any render
  // (a page that is still loading); the request is cleared once it is served.
  // eslint-disable-next-line @eslint-react/exhaustive-deps
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending === null || pending >= count) return;
    pendingFocusRef.current = null;
    setActiveIndex(pending);
    optionsRef.current.get(pending)?.focus();
  });

  // A new result list drops a focus request of the old one.
  useEffect(() => {
    pendingFocusRef.current = null;
  }, [generation]);

  /** Options that fit the visible height; {@link DEFAULT_PAGE_STEP} when nothing is measured. */
  const pageStep = () => {
    const list = viewportRef?.current ?? listRef.current;
    const row = optionsRef.current.get(active);
    const height = list?.clientHeight ?? 0;
    const rowHeight = row?.offsetHeight ?? 0;
    return height > 0 && rowHeight > 0
      ? Math.max(1, Math.floor(height / rowHeight))
      : DEFAULT_PAGE_STEP;
  };

  /** Take the key and focus `target`, kept within the options. Only while there are options. */
  const moveTo = (event, target) => {
    event.preventDefault();
    focusIndex(Math.max(0, Math.min(count - 1, target)));
  };

  /** PageDown: a page further; on the last option, load more and focus the first new one. */
  const pageDown = event => {
    if (active !== count - 1) {
      moveTo(event, active + pageStep());
      return;
    }
    event.preventDefault();
    if (onLoadMore()) focusAfterLoad(count);
  };

  const onKeyDown = event => {
    if (count === 0) return;
    const last = count - 1;
    const move = target => moveTo(event, target);
    switch (event.key) {
      case 'ArrowDown':
        if (selectable && event.shiftKey && active < last) onExtend(active + 1);
        move(active + 1);
        break;
      case 'ArrowUp':
        if (selectable && event.shiftKey && active > 0) onExtend(active - 1);
        move(active - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(last);
        break;
      case 'PageUp':
        move(active - pageStep());
        break;
      case 'PageDown':
        pageDown(event);
        break;
      case ' ':
      case 'Spacebar':
        event.preventDefault();
        if (selectable) onToggle(active, { shift: event.shiftKey });
        break;
      case 'Enter':
        event.preventDefault();
        onActivate(active);
        break;
      default:
        if (selectable && isSelectAllKey(event)) {
          event.preventDefault();
          onSelectAll();
        }
    }
  };

  /** Stable: rows are memoised, so what they receive must not change on every render. */
  const registerOption = useCallback((index, node) => {
    if (node) optionsRef.current.set(index, node);
    else if (optionsRef.current.get(index)) optionsRef.current.delete(index);
  }, []);

  const onOptionFocus = useCallback(index => setActiveIndex(index), []);

  return {
    activeIndex: active,
    listRef,
    onKeyDown,
    registerOption,
    onOptionFocus,
    focusIndex,
    focusAfterLoad
  };
}
