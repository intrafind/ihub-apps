// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';

/** Air between the bar and the control the browser scrolls into view, in pixels. */
const GAP = 8;

/**
 * Everything that can scroll the element: its ancestors with a scrolling
 * overflow, and the document (the window's scroller).
 *
 * @param {HTMLElement} element
 * @returns {HTMLElement[]}
 */
function scrollContainersOf(element) {
  const root = document.documentElement;
  const found = [];
  for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
    const { overflowY } = window.getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') found.push(node);
  }
  found.push(root);
  return found;
}

/**
 * Keeps a bar that sticks to the bottom of its scroll area from covering the
 * control that has the keyboard focus (WCAG 2.2, 2.4.11 Focus Not Obscured).
 *
 * A browser scrolls a newly focused control just into view, to the bottom
 * edge, which is where the bar lies. While the bar is shown, its height is
 * therefore reserved as `scroll-padding-bottom` on everything that scrolls
 * it: the browser then stops above the bar. The height is measured, because
 * the bar wraps to several rows on a narrow window, and measured again when
 * the bar or the window changes size (the scroll area can be another one
 * then). What the containers had before comes back when the bar goes.
 *
 * Safari (WebKit) ignores `scroll-padding` when it scrolls a focused control
 * into view, so a control that the focus reaches can still end up under the
 * bar. After each focus change the control is therefore measured, and when the
 * bar covers it, its scroll area scrolls on by the covered part. Where the
 * browser has kept the space, nothing is covered and nothing moves.
 *
 * @param {{ current: HTMLElement|null }} barRef - The bar.
 * @param {boolean} shown - The bar is rendered.
 */
export function useStickyBarSpace(barRef, shown) {
  useEffect(() => {
    const bar = barRef.current;
    if (!shown || !bar) return undefined;

    // What each container had before, to put it back.
    const before = new Map();
    const release = () => {
      for (const [node, value] of before) {
        if (value) node.style.setProperty('scroll-padding-bottom', value);
        else node.style.removeProperty('scroll-padding-bottom');
      }
      before.clear();
    };
    const reserve = () => {
      release();
      const space = `${Math.ceil(bar.getBoundingClientRect().height) + GAP}px`;
      for (const node of scrollContainersOf(bar)) {
        before.set(node, node.style.getPropertyValue('scroll-padding-bottom'));
        node.style.setProperty('scroll-padding-bottom', space);
      }
    };

    let frame = 0;
    const uncover = event => {
      const target = event.target;
      if (!(target instanceof Element) || bar.contains(target)) return;
      cancelAnimationFrame(frame);
      // After the browser's own scroll to the control, which can follow the event.
      frame = requestAnimationFrame(() => {
        const barBox = bar.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        const covered = box.bottom + GAP - barBox.top;
        if (covered <= 0 || box.right <= barBox.left || box.left >= barBox.right) return;
        // Only a control that scrolls with the bar's area: a sidebar beside it does not.
        const [scroller] = scrollContainersOf(target);
        if (scrollContainersOf(bar).includes(scroller)) scroller.scrollBy({ top: covered });
      });
    };

    reserve();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reserve) : null;
    observer?.observe(bar);
    window.addEventListener('resize', reserve);
    document.addEventListener('focusin', uncover);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', reserve);
      document.removeEventListener('focusin', uncover);
      cancelAnimationFrame(frame);
      release();
    };
  }, [barRef, shown]);
}

export default useStickyBarSpace;
