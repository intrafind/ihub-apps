// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Layout rules of the project "Add item" dialog (`AddProjectItemDialog`):
 * which classes the shared `Modal` gets for the active tab, how the header
 * looks when a tab collapses it, and how the arrow keys move between the
 * kind tabs. Kept out of the component so the rules are plain functions that
 * unit tests call directly.
 */

/**
 * Modal sizing of an ordinary tab: today's width, and the `Modal` defaults
 * for everything else (`max-h-[90vh]`, `p-4` around the panel).
 */
const DEFAULT_SIZING = Object.freeze({
  maxWidthClassName: 'max-w-3xl'
});

/**
 * Modal sizing of a tab that declares `wide` (the iFinder browser, frontend
 * concept §1.13): 1152 px wide, a fixed 88 vh height so lists scroll inside
 * the tab rather than the dialog growing, and below 640 px a full-screen
 * sheet (no overlay padding, full height, square corners).
 */
const WIDE_SIZING = Object.freeze({
  maxWidthClassName: 'max-w-6xl',
  maxHeightClassName: 'max-h-[88vh] h-[88vh]',
  overlayPaddingClassName: 'p-0 sm:p-4',
  panelClassName: 'max-sm:h-full max-sm:max-h-none max-sm:rounded-none'
});

/**
 * The size props the dialog passes to `Modal` for its active tab.
 *
 * @param {{wide?: boolean}|null|undefined} tab - The active tab; a tab with
 *   `wide: true` gets the wide sheet, every other tab today's size.
 * @returns {{maxWidthClassName: string, maxHeightClassName?: string,
 *   overlayPaddingClassName?: string, panelClassName?: string}} Props to spread
 *   onto `Modal`. An ordinary tab sets only the width, so the `Modal` defaults
 *   stay in force for the rest.
 *
 * @example
 * <Modal {...itemDialogModalSizing(tab)} isOpen onClose={close}>…</Modal>
 */
export function itemDialogModalSizing(tab) {
  return tab?.wide === true ? WIDE_SIZING : DEFAULT_SIZING;
}

/**
 * Whether the tab panel stretches to the dialog's height: only in the wide
 * sheet, whose height is fixed. An ordinary tab keeps its content height.
 *
 * @param {{wide?: boolean}|null|undefined} tab
 * @returns {boolean}
 */
export function itemDialogFillsHeight(tab) {
  return tab?.wide === true;
}

/**
 * Classes of the dialog header (title, usage bar, kind tabs). Expanded, it is
 * today's header. Compact, it is one 44 px row: the title truncated, the tabs
 * in a single row beside it. The padding animates between the two only when
 * the user has not asked for reduced motion (`motion-safe:` / `motion-reduce:`).
 *
 * @param {boolean} compact - The active tab asked for the compact header.
 * @returns {string}
 */
export function itemDialogHeaderClassName(compact) {
  const motion =
    'motion-safe:transition-[padding] motion-safe:duration-200 motion-reduce:transition-none';
  const border = 'border-b border-gray-200 dark:border-gray-700';
  return compact
    ? `h-11 px-4 flex items-center gap-3 min-w-0 ${border} ${motion}`
    : `px-6 pt-5 pb-3 ${border} ${motion}`;
}

/**
 * Keys that move between the kind tabs (WAI-ARIA tabs pattern, as in
 * `AdminTabs`): previous / next with wrap-around, first / last.
 */
const TAB_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

/**
 * The tab a key press on the kind tabs moves to. Disabled tabs are skipped:
 * the arrows go to the previous / next enabled tab, wrapping at either end,
 * and Home / End go to the first / last enabled tab.
 *
 * @param {Array<{id: string, enabled?: boolean}>} tabs - The tabs in display order.
 * @param {string|null|undefined} currentId - The tab that has focus.
 * @param {string} key - `KeyboardEvent.key`.
 * @returns {string|null} The id of the tab to select and focus (the current
 *   one when it is the only enabled tab), or `null` when the key is not a tab
 *   key or no tab is enabled.
 *
 * @example
 * const tabs = [{ id: 'upload', enabled: true }, { id: 'cloud', enabled: false }, { id: 'url', enabled: true }];
 * nextItemDialogTab(tabs, 'upload', 'ArrowRight'); // => 'url'
 * nextItemDialogTab(tabs, 'url', 'ArrowRight'); // => 'upload'
 */
export function nextItemDialogTab(tabs, currentId, key) {
  if (!TAB_KEYS.has(key)) return null;
  const list = tabs || [];
  const enabled = list.filter(tab => tab.enabled);
  if (enabled.length === 0) return null;
  let nextId = null;
  if (key === 'Home') nextId = enabled[0].id;
  else if (key === 'End') nextId = enabled[enabled.length - 1].id;
  else {
    const step = key === 'ArrowRight' ? 1 : -1;
    const start = list.findIndex(tab => tab.id === currentId);
    // Walk the full list from the current tab so a disabled current tab
    // still moves to its nearest enabled neighbour.
    for (let offset = 1; offset <= list.length; offset += 1) {
      const index = (((start + step * offset) % list.length) + list.length) % list.length;
      if (list[index].enabled) {
        nextId = list[index].id;
        break;
      }
    }
  }
  return nextId;
}
