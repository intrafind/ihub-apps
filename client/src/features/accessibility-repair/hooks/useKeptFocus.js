// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';

/**
 * Keeps the focus when a part of the page is replaced: if the control that had
 * it is gone, the focus goes to the heading of what is there now.
 *
 * @param {string} shown - Which content the part shows; another value means it was replaced.
 * @returns {{ headingRef: Object, area: { onFocus: Function, onBlur: Function } }} `area` goes onto
 *   the element around the part, `headingRef` onto a heading in it that takes the focus.
 */
export function useKeptFocus(shown) {
  const headingRef = useRef(null);
  const hasFocusRef = useRef(false);
  useEffect(() => {
    if (!hasFocusRef.current || document.activeElement !== document.body) return;
    headingRef.current?.focus();
  }, [shown]);
  return {
    headingRef,
    area: {
      onFocus: () => {
        hasFocusRef.current = true;
      },
      // Another window in front is no reason: the control still has the focus then.
      onBlur: ({ currentTarget, relatedTarget }) => {
        hasFocusRef.current =
          currentTarget.contains(relatedTarget) || currentTarget.contains(document.activeElement);
      }
    }
  };
}
