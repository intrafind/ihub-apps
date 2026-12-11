// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The colours of the iFinder browser that more than one component uses and
 * that no semantic token has yet (docs/design-tokens.md, "When to use which":
 * a palette pair is replaced only by a token with the same light and dark
 * value). Every other colour of the browser is a token utility (`bg-surface`,
 * `text-fg-muted`, `border-line`, …).
 *
 * These follow the customer's primary colour where they are `indigo-*` (the
 * ramp remap), but not the customer's surface and text colours. Replace one
 * by a token as soon as a token with its values exists.
 *
 * @module features/ifinder-browser/components/toneClasses
 */

/**
 * Error text (a query the syntax check refused, facet values that failed) and
 * the icon of an error notice: red-700, red-300 in dark mode (6.4:1 on white,
 * 7.6:1 on gray-800).
 */
export const ERROR_TEXT_CLASS = 'text-red-700 dark:text-red-300'; // palette-ok: no token has red-700/red-300 (text-danger is red-600/red-400)

/**
 * Why a document cannot be chosen ("no room left"), in its row and in the
 * preview: amber-800, amber-300 in dark mode (7.1:1 on white, 10.2:1 on
 * gray-800).
 */
export const WARNING_TEXT_CLASS = 'text-amber-800 dark:text-amber-300'; // palette-ok: no token has amber-800/amber-300 (text-warning is amber-700/amber-400)

/**
 * The primary tint of the active option of the profile list, the chosen
 * passage of the preview and a filter chip: primary-50, primary-950 at 50 %
 * in dark mode.
 */
export const PRIMARY_TINT_CLASS = 'bg-indigo-50 dark:bg-indigo-950/50'; // palette-ok: no token has primary-50 with a primary-950 dark step (bg-primary-subtle is primary-900 at 30 %)

/**
 * The note at the top of the review ("12 documents", "Add to this
 * collection"): a primary edge on the selected-row tint (primary-50 at 60 %,
 * primary-950 at 40 % in dark mode).
 */
export const PRIMARY_NOTE_CLASS =
  'border-indigo-200 bg-indigo-50/60 dark:border-indigo-800 dark:bg-indigo-950/40'; // palette-ok: no token has these pairs (bg-primary-subtle is primary-900 at 30 % in dark mode)

/**
 * The edge of a warning box (a notice, a review check, a partial add) on
 * `bg-warning-subtle`: amber-200, amber-800 in dark mode.
 */
export const WARNING_EDGE_CLASS = 'border-amber-200 dark:border-amber-800'; // palette-ok: no token has the amber-200/amber-800 edge

/** The icon of a warning box: amber-700, amber-300 in dark mode. */
export const WARNING_ICON_CLASS = 'text-amber-700 dark:text-amber-300'; // palette-ok: no token has amber-700/amber-300 (text-warning is amber-700/amber-400)
