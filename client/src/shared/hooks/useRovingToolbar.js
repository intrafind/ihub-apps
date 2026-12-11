// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useLayoutEffect, useRef } from 'react';

/** The items a toolbar moves between: marked, visible and not disabled. */
const ITEM_SELECTOR =
  '[data-toolbar-item]:not([disabled]), [data-toolbar-group] button:not([disabled])';

/**
 * Roving focus for a `role="toolbar"` (WAI-ARIA APG toolbar pattern): the
 * toolbar is one Tab stop, ←/→ move between its items, Home and End go to the
 * first and the last. The item that last had the focus keeps `tabIndex=0`.
 *
 * Items are the descendants marked `data-toolbar-item`, and the buttons inside
 * a `data-toolbar-group` (a component that renders its own buttons, such as
 * read aloud or the star rating). Anything else inside
 * the toolbar (a popover's text field, a menu that opened from an item) keeps
 * its own keys: the handler only acts on a key pressed on an item.
 *
 * @returns {{ ref: import('react').RefObject<HTMLElement>, onKeyDown: Function, onFocus: Function }}
 *   Spread `onKeyDown` and `onFocus` on the toolbar element and set `ref` on it
 *
 * @example
 * const toolbar = useRovingToolbar();
 * <div role="toolbar" ref={toolbar.ref} onKeyDown={toolbar.onKeyDown} onFocus={toolbar.onFocus}>
 *   <button data-toolbar-item>Copy</button>
 * </div>
 */
export function useRovingToolbar() {
  const ref = useRef(null);
  const activeRef = useRef(0);

  const itemsOf = useCallback(
    () => (ref.current ? Array.from(ref.current.querySelectorAll(ITEM_SELECTOR)) : []),
    []
  );

  const applyTabIndex = useCallback(() => {
    const items = itemsOf();
    if (items.length === 0) return;
    const active = Math.min(activeRef.current, items.length - 1);
    items.forEach((item, index) => {
      item.tabIndex = index === active ? 0 : -1;
    });
  }, [itemsOf]);

  // After every render (items come and go with the answer's state): one Tab
  // stop, no more. Cheap: a toolbar has a handful of items.
  useLayoutEffect(() => {
    applyTabIndex();
  });

  const onFocus = useCallback(
    event => {
      const index = itemsOf().indexOf(event.target);
      if (index < 0) return;
      activeRef.current = index;
      applyTabIndex();
    },
    [itemsOf, applyTabIndex]
  );

  const onKeyDown = useCallback(
    event => {
      const items = itemsOf();
      const index = items.indexOf(event.target);
      if (index < 0) return;
      let next = null;
      if (event.key === 'ArrowRight') next = (index + 1) % items.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = items.length - 1;
      if (next === null) return;
      event.preventDefault();
      activeRef.current = next;
      applyTabIndex();
      items[next].focus();
    },
    [itemsOf, applyTabIndex]
  );

  return { ref, onKeyDown, onFocus };
}

export default useRovingToolbar;
