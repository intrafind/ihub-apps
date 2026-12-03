// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The scrolling document text of the preview (`TextPassageViewer`,
 * `PdfPassageViewer`) as a keyboard-reachable region, and the arithmetic of
 * stepping through its highlights. Shared by both viewers and
 * `DocumentPreviewModal`, so the two viewers expose the same region and the
 * preview announces the same position the viewers move to.
 */

/**
 * Classes of the region's focus indicator: an inset ring (the region scrolls
 * and clips anything outside it), replacing the outline that stays hidden but
 * still shows in forced-colors mode (WCAG 2.4.7).
 */
export const DOCUMENT_TEXT_REGION_FOCUS_CLASS =
  'focus:outline-hidden focus-visible:ring-2 ring-inset ring-indigo-500';

/**
 * The attributes that make a viewer's scroll container a named region that
 * the keyboard can reach and scroll (axe `scrollable-region-focusable`), with
 * the keys that step through the highlights while it has focus.
 *
 * @param {(key: string, fallback: string) => string} t - The translation function.
 * @returns {{tabIndex: number, role: string, 'aria-label': string, 'aria-keyshortcuts': string}}
 *   Props to spread onto the scroll container.
 *
 * @example
 * <div ref={setScrollContainer} {...documentTextRegionProps(t)} className={`overflow-auto ${DOCUMENT_TEXT_REGION_FOCUS_CLASS}`} />
 */
export function documentTextRegionProps(t) {
  return {
    tabIndex: 0,
    role: 'region',
    'aria-label': t('documentPreview.documentText', 'Document text'),
    'aria-keyshortcuts': 'Enter Shift+Enter'
  };
}

/**
 * Hands a DOM node to a ref the caller passed in, whichever kind it is.
 *
 * @param {((node: HTMLElement|null) => void)|{current: HTMLElement|null}|null|undefined} ref
 * @param {HTMLElement|null} node
 * @returns {void}
 */
export function assignRef(ref, node) {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
}

/**
 * The highlight a step lands on, as both viewers compute it: one forward or
 * back, wrapping at either end.
 *
 * @param {number} current - The highlight shown now (`-1` for none yet).
 * @param {number} total - How many highlights there are.
 * @param {1|-1} delta - `1` for the next highlight, `-1` for the previous one.
 * @returns {number} The index of the highlight after the step, or `-1` when
 *   there is none.
 *
 * @example
 * nextMatchIndex(11, 12, 1); // => 0
 * nextMatchIndex(0, 12, -1); // => 11
 */
export function nextMatchIndex(current, total, delta) {
  // `total > 0` rather than `total <= 0`, so a missing or NaN total also
  // yields -1.
  if (total > 0) return (((current + delta) % total) + total) % total;
  return -1;
}
