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
 * Whether a tab gets the wide sheet: it declares `wide: true` and can be used.
 * A disabled wide tab shows only the notice that explains why (`DisabledTabNotice`),
 * which needs no wide sheet.
 *
 * @param {{wide?: boolean, enabled?: boolean}|null|undefined} tab
 * @returns {boolean}
 */
function isWideTab(tab) {
  return tab?.wide === true && tab.enabled !== false;
}

/**
 * The size props the dialog passes to `Modal` for its active tab.
 *
 * @param {{wide?: boolean, enabled?: boolean}|null|undefined} tab - The active
 *   tab; a usable tab with `wide: true` gets the wide sheet, every other tab
 *   (a disabled wide tab included) today's size.
 * @returns {{maxWidthClassName: string, maxHeightClassName?: string,
 *   overlayPaddingClassName?: string, panelClassName?: string}} Props to spread
 *   onto `Modal`. An ordinary tab sets only the width, so the `Modal` defaults
 *   stay in force for the rest.
 *
 * @example
 * <Modal {...itemDialogModalSizing(tab)} isOpen onClose={close}>…</Modal>
 */
export function itemDialogModalSizing(tab) {
  return isWideTab(tab) ? WIDE_SIZING : DEFAULT_SIZING;
}

/**
 * Whether the tab panel stretches to the dialog's height: only in the wide
 * sheet, whose height is fixed. An ordinary tab keeps its content height.
 *
 * @param {{wide?: boolean, enabled?: boolean}|null|undefined} tab
 * @returns {boolean}
 */
export function itemDialogFillsHeight(tab) {
  return isWideTab(tab);
}

/**
 * Whether the active tab shows the project's usage itself, so the dialog
 * leaves out its own usage bar. A tab declares it with `ownsUsage: true` (the
 * iFinder browser keeps its meter, with the documents it has selected as the
 * pending segment, in its own footer: mockups screens 2–4 and 7). A disabled
 * tab shows only its notice, so the dialog keeps its bar there.
 *
 * @param {{ownsUsage?: boolean, enabled?: boolean}|null|undefined} tab
 * @returns {boolean}
 *
 * @example
 * itemDialogTabOwnsUsage({ id: 'ifinder', ownsUsage: true, enabled: true }); // => true
 * itemDialogTabOwnsUsage({ id: 'url', enabled: true }); // => false
 */
export function itemDialogTabOwnsUsage(tab) {
  return tab?.ownsUsage === true && tab.enabled !== false;
}

/**
 * Classes of the dialog header (title, usage bar, kind tabs). Expanded, it is
 * today's header. Compact, it is one 44 px row of the title (truncated) and
 * the tabs beside it; compacting touches only those two, the usage bar is the
 * dialog's business (see `itemDialogTabOwnsUsage`). The padding animates
 * between the two only when the user has not asked for reduced motion
 * (`motion-safe:` / `motion-reduce:`).
 *
 * @param {boolean} compact - The active tab asked for the compact header.
 * @returns {string}
 */
export function itemDialogHeaderClassName(compact) {
  const motion =
    'motion-safe:transition-[padding] motion-safe:duration-200 motion-reduce:transition-none';
  const border = 'border-b border-gray-200 dark:border-gray-700'; // palette-ok: moved unchanged from AddProjectItemDialog.jsx, where add-item-dialog-regression.test.jsx pins main's header classes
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
 * The tab a key press on the kind tabs moves to (WAI-ARIA Authoring Practices
 * tabs pattern). Every tab is a stop, disabled ones included: the arrows go
 * to the previous / next tab, wrapping at either end, and Home / End go to the
 * first / last tab. A disabled tab is selected like any other and keeps
 * `aria-disabled`; its panel shows the notice that says why it cannot be used,
 * which a keyboard user could otherwise never reach (mouse users click the
 * tab and read it).
 *
 * @param {Array<{id: string, enabled?: boolean}>} tabs - The tabs in display order.
 * @param {string|null|undefined} currentId - The tab that has focus. An id
 *   that is not in `tabs` starts outside the list: → goes to the first tab,
 *   ← to the last one.
 * @param {string} key - `KeyboardEvent.key`.
 * @returns {string|null} The id of the tab to select and focus (the current
 *   one when it is the only tab), or `null` when the key is not a tab key or
 *   there is no tab.
 *
 * @example
 * const tabs = [{ id: 'upload', enabled: true }, { id: 'page', enabled: false }, { id: 'url', enabled: true }];
 * nextItemDialogTab(tabs, 'upload', 'ArrowRight'); // => 'page'
 * nextItemDialogTab(tabs, 'url', 'ArrowRight'); // => 'upload'
 * nextItemDialogTab(tabs, 'gone', 'ArrowLeft'); // => 'url'
 */
export function nextItemDialogTab(tabs, currentId, key) {
  if (!TAB_KEYS.has(key)) return null;
  const list = tabs || [];
  if (list.length === 0) return null;
  if (key === 'Home') return list[0].id;
  if (key === 'End') return list.at(-1).id;
  const start = list.findIndex(tab => tab.id === currentId);
  if (start === -1) return key === 'ArrowRight' ? list[0].id : list.at(-1).id;
  const step = key === 'ArrowRight' ? 1 : -1;
  return list[(start + step + list.length) % list.length].id;
}
