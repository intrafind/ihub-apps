// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { BUTTON_VARIANT_CLASSES } from '../../../shared/components/Button';

/**
 * The button looks of the iFinder browser, in one place so every button of a
 * kind looks and behaves the same in light and dark mode (frontend.md 1.13).
 * Each string carries the colours, the disabled look and the 44 px touch
 * target (`pointer-coarse:min-h-11`); the caller adds padding and layout.
 *
 * The colours are semantic tokens (docs/design-tokens.md), so a customer theme
 * and the IntraFind look reach these buttons too:
 *
 * - The primary button takes its colours from the shared `Button`'s `primary`
 *   variant (`bg-primary`, `text-on-primary`, hover and pressed fills, the
 *   focus ring). Only the colours: the browser's buttons keep their own size,
 *   padding and radius, which `buttonClassName()` would replace. `bg-primary`
 *   stays the 600 step in dark mode too: white text on `indigo-500` falls
 *   below 4.5:1, on `indigo-600` it does not.
 * - The outlined button is not `Button`'s `secondary` variant: its border is
 *   the control border (`border-line-control`, gray-500/gray-400, 3:1 against
 *   the surface) where `secondary` has a gray-300 one, and it has no fill.
 * - The link button's text is primary-700, primary-300 in dark mode. No token
 *   has that pair: `text-primary-fg` (primary-400 in dark mode) is 4.48:1 on
 *   the amber note of the filter chips, which carries a link button.
 *
 * @module features/ifinder-browser/components/buttonClasses
 */

/** A filled button: Search, Try again, Restore, Review and add, Select in the preview. */
export const PRIMARY_BUTTON_CLASS = `rounded-md text-sm font-medium ${BUTTON_VARIANT_CLASSES.primary} focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none disabled:opacity-60 pointer-coarse:min-h-11`;

/** An outlined button: Filters (n), Load more, Select all shown, Show document, Upload files instead. */
export const SECONDARY_BUTTON_CLASS =
  'rounded-md border border-line-control text-sm font-medium text-fg hover:bg-surface-muted disabled:opacity-60 pointer-coarse:min-h-11';

/** A text button that reads like a link: View, Clear, Undo, Show more, Reset, Cancel. */
export const LINK_BUTTON_CLASS =
  'rounded text-sm font-medium text-indigo-700 hover:underline disabled:opacity-60 pointer-coarse:min-h-11 dark:text-indigo-300'; // palette-ok: primary-700/primary-300 link text; no token has this pair (text-primary-fg is 4.48:1 on the dark amber note)

/**
 * The heights the controls of one row share, so that a select, an outlined and
 * a filled button line up whatever their border or padding (a border adds 2 px
 * to a padded button, a select draws its own box). The caller adds
 * `inline-flex items-center` and the horizontal padding, no vertical padding.
 * On a touch screen `pointer-coarse:min-h-11` of the button classes still
 * raises every control of the row to 44 px together.
 *
 * - `toolbar`: the line above the results (Filters (n), Sort, Select all shown,
 *   Keep this search).
 * - `footer`: the footer's actions (Cancel, Review and add, Save search).
 */
export const CONTROL_HEIGHT_CLASS = Object.freeze({
  toolbar: 'h-8',
  footer: 'h-9'
});

/**
 * An icon button in a filter group's header row (plan S13, S14): the exclude
 * toggle and an added group's remove button. 28 px square (WCAG 2.2 2.5.8
 * asks at least 24 px), 44 px on a touch screen. The caller adds
 * {@link HEADER_ICON_BUTTON_IDLE_CLASS} or {@link HEADER_ICON_BUTTON_PRESSED_CLASS}.
 */
export const HEADER_ICON_BUTTON_CLASS =
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none pointer-coarse:h-11 pointer-coarse:w-11';

/** A header icon button at rest: muted, the group's hover fill. */
export const HEADER_ICON_BUTTON_IDLE_CLASS =
  'text-fg-muted hover:bg-surface-muted hover:text-fg dark:hover:bg-surface-muted/50';

/**
 * A pressed exclude toggle: the danger tint and its text colour (the semantic
 * tokens, so a customer look reaches it). Not the only sign: the group's
 * heading shows "not", and its ticked values are struck through.
 */
export const HEADER_ICON_BUTTON_PRESSED_CLASS =
  'bg-danger-subtle text-danger hover:text-danger-strong';
