// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useCallback } from 'react';

/**
 * Selector string for the candidates of the Tab order: interactive HTML
 * elements plus elements with an explicit tabindex. The candidates are
 * narrowed further in {@link getFocusableElements}, because a selector cannot
 * see the one rule that matters most: an element whose `tabIndex` is negative
 * (a roving tab list's unselected tabs, a `<button tabindex="-1">`) can be
 * focused from script but is not in the Tab order, so it is never a stop of
 * the trap, and in particular never its first or last stop.
 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

/**
 * Queries the elements of a container that are in the Tab order: the stops
 * Tab and Shift+Tab move between, in DOM order.
 *
 * Left out are elements with a negative `tabIndex` (reachable from script
 * only, such as the unselected tabs of a roving tab list), elements inside an
 * `inert` subtree or with the `hidden` attribute, and elements that are hidden
 * via CSS (display:none) or have zero dimensions, since those cannot receive
 * focus in practice.
 *
 * @param {HTMLElement} container - The DOM element to search within
 * @returns {HTMLElement[]} Array of tabbable elements in DOM order
 *
 * @example
 * // <div><button tabindex="-1">Upload</button><button>Text</button></div>
 * getFocusableElements(div); // => [<button>Text</button>]
 */
export function getFocusableElements(container) {
  if (!container) return [];
  const elements = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
  return elements.filter(el => {
    // Focusable from script only: not a stop of the Tab order.
    if (el.tabIndex < 0) return false;
    // Inert or hidden subtrees take no focus at all.
    if (el.closest('[inert], [hidden]')) return false;
    // Exclude elements hidden from the layout
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
    return el.offsetWidth > 0 || el.offsetHeight > 0;
  });
}

/**
 * Custom hook that traps keyboard focus within a container element.
 *
 * When activated, the hook saves the currently focused element, moves focus into
 * the container, and intercepts Tab / Shift+Tab so focus cycles within the
 * container boundaries. When deactivated it optionally restores focus to the
 * previously focused element.
 *
 * Focusable elements are re-queried on every Tab press, so dynamically added or
 * removed elements are handled automatically without a MutationObserver.
 *
 * @param {React.RefObject<HTMLElement>} containerRef - Ref to the container that should trap focus
 * @param {Object} options - Configuration options
 * @param {boolean} options.isActive - Whether the focus trap is currently active
 * @param {React.RefObject<HTMLElement>} [options.initialFocusRef] - Ref to the element that should
 *   receive focus when the trap activates. Falls back to the first focusable element.
 * @param {boolean} [options.returnFocusOnDeactivate=true] - Whether to restore focus to the
 *   previously focused element when the trap deactivates
 *
 * @example
 * function Modal({ isOpen, onClose }) {
 *   const containerRef = useRef(null);
 *   const closeBtnRef = useRef(null);
 *
 *   useFocusTrap(containerRef, {
 *     isActive: isOpen,
 *     initialFocusRef: closeBtnRef,
 *     returnFocusOnDeactivate: true
 *   });
 *
 *   return (
 *     <div ref={containerRef} role="dialog" aria-modal="true">
 *       <button ref={closeBtnRef} onClick={onClose}>Close</button>
 *       <p>Modal content</p>
 *     </div>
 *   );
 * }
 */
export function useFocusTrap(
  containerRef,
  { isActive, initialFocusRef, returnFocusOnDeactivate = true }
) {
  /** Stores the element that had focus before the trap was activated. */
  const previousFocusRef = useRef(null);
  /**
   * The restore that a cleanup queued and that has not run yet. An activation
   * that follows at once (React StrictMode runs effects twice in development,
   * or the dependencies changed) takes it over instead of letting it pull the
   * focus out of the container a moment later.
   */
  const pendingRestoreRef = useRef(null);

  /**
   * Handles Tab and Shift+Tab key presses to keep focus cycling within the
   * container. Focusable elements are re-queried each time so that elements
   * added or removed after activation are included.
   *
   * @param {KeyboardEvent} event - The keydown event
   */
  const handleKeyDown = useCallback(
    event => {
      if (event.key !== 'Tab') return;

      const container = containerRef.current;
      if (!container) return;

      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        // No focusable elements — prevent Tab from leaving the container
        event.preventDefault();
        return;
      }

      const firstElement = focusable[0];
      const lastElement = focusable[focusable.length - 1];

      if (event.shiftKey) {
        // Shift+Tab: from the first element, or from the container itself
        // (focused by a click on non-focusable content), wrap to the last
        if (document.activeElement === firstElement || document.activeElement === container) {
          event.preventDefault();
          lastElement.focus();
        }
      } else {
        // Tab: if on the last element, wrap to the first
        if (document.activeElement === lastElement) {
          event.preventDefault();
          firstElement.focus();
        }
      }
    },
    [containerRef]
  );

  useEffect(() => {
    if (!isActive) return;

    const container = containerRef.current;
    if (!container) return;

    // Save the element that currently holds focus so we can restore it later.
    // When a restore is still queued, the trap was only re-run: keep the
    // element from before the first activation and cancel that restore.
    if (pendingRestoreRef.current) {
      previousFocusRef.current = pendingRestoreRef.current.element;
      pendingRestoreRef.current = null;
    } else {
      previousFocusRef.current = document.activeElement;
    }

    // Move focus into the container
    if (initialFocusRef?.current) {
      initialFocusRef.current.focus();
    } else {
      const focusable = getFocusableElements(container);
      if (focusable.length > 0) {
        focusable[0].focus();
      }
    }

    // Attach the keydown listener to the container so it only fires when the
    // trap is active and focus is inside the container or its descendants.
    container.addEventListener('keydown', handleKeyDown);

    return () => {
      container.removeEventListener('keydown', handleKeyDown);

      // Restore focus to the element that was focused before activation
      if (returnFocusOnDeactivate && previousFocusRef.current) {
        // Use a microtask so the DOM has settled before we attempt to refocus.
        // This avoids race conditions when the container is unmounted at the
        // same time the trap is deactivated.
        const elementToRestore = previousFocusRef.current;
        previousFocusRef.current = null;
        const pending = { element: elementToRestore };
        pendingRestoreRef.current = pending;
        queueMicrotask(() => {
          // Taken over by an activation that followed at once.
          if (pendingRestoreRef.current !== pending) return;
          pendingRestoreRef.current = null;
          // Focus that something moved on purpose to an element outside the
          // trap (the page heading after a confirmed delete, another dialog
          // that opened meanwhile) stays there. Focus that was inside the
          // removed container has fallen to <body> and is restored.
          const active = document.activeElement;
          const movedAway =
            active && active !== document.body && active.isConnected && !container.contains(active);
          if (movedAway) return;
          if (elementToRestore && typeof elementToRestore.focus === 'function') {
            elementToRestore.focus();
          }
        });
      }
    };
  }, [isActive, containerRef, initialFocusRef, returnFocusOnDeactivate, handleKeyDown]);
}

export default useFocusTrap;
